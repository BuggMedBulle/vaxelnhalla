import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './supabase.js'

const DEFAULT_TRACK = 'Allmänt'
const MESSAGE_LIMIT = 300

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })
}

function formatDay(iso) {
  const d = new Date(iso)
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Idag'
  if (d.toDateString() === yesterday.toDateString()) return 'Igår'
  return d.toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' })
}

function relative(iso) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000
  if (diff < 60) return 'nyss'
  if (diff < 3600) return `${Math.floor(diff / 60)} min`
  if (diff < 86400) return `${Math.floor(diff / 3600)} h`
  return new Date(iso).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' })
}

export default function Chat({ session }) {
  const me = session.user
  const myEmail = me.email.toLowerCase()

  const [members, setMembers] = useState(null) // null = laddar
  const [tracks, setTracks] = useState([])
  const [, setReads] = useState({}) // track_id -> last_read_at
  const [unread, setUnread] = useState({}) // track_id -> antal
  const [activeId, setActiveId] = useState(() => localStorage.getItem('spar.active') || null)
  const [messages, setMessages] = useState([])
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [mobileView, setMobileView] = useState('list') // list | chat
  const [showArchived, setShowArchived] = useState(false)

  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId

  const nameFor = useCallback(
    (email) => {
      const m = members?.find((x) => x.email.toLowerCase() === (email || '').toLowerCase())
      return m?.display_name || email
    },
    [members],
  )

  const isMember = members?.some((m) => m.email.toLowerCase() === myEmail)
  const other = members?.find((m) => m.email.toLowerCase() !== myEmail)

  // ---------- Initial laddning ----------
  useEffect(() => {
    let cancelled = false
    async function load() {
      const [{ data: mem }, { data: tr }, { data: rd }] = await Promise.all([
        supabase.from('members').select('*'),
        supabase.from('tracks').select('*').order('last_message_at', { ascending: false }),
        supabase.from('track_reads').select('*'),
      ])
      if (cancelled) return
      setMembers(mem || [])
      const readMap = Object.fromEntries((rd || []).map((r) => [r.track_id, r.last_read_at]))
      setReads(readMap)

      let list = tr || []
      const meIsMember = (mem || []).some((m) => m.email.toLowerCase() === myEmail)
      if (meIsMember && list.length === 0) {
        const { data: created } = await supabase
          .from('tracks')
          .insert({ title: DEFAULT_TRACK, emoji: '💬' })
          .select()
          .single()
        if (created) list = [created]
      }
      setTracks(list)
      setActiveId((cur) => (cur && list.some((t) => t.id === cur) ? cur : list[0]?.id || null))

      // Räkna olästa för spår med nyare aktivitet än senaste läsning
      const counts = {}
      await Promise.all(
        list.map(async (t) => {
          const since = readMap[t.id]
          if (since && new Date(t.last_message_at) <= new Date(since)) return
          let q = supabase
            .from('messages')
            .select('id', { count: 'exact', head: true })
            .eq('track_id', t.id)
            .neq('author_id', me.id)
          if (since) q = q.gt('created_at', since)
          const { count } = await q
          if (count) counts[t.id] = count
        }),
      )
      if (!cancelled) setUnread(counts)
    }
    load()
    return () => {
      cancelled = true
    }
  }, [me.id, myEmail])

  // ---------- Markera som läst ----------
  const markRead = useCallback(async (trackId) => {
    if (!trackId) return
    const now = new Date().toISOString()
    setReads((r) => ({ ...r, [trackId]: now }))
    setUnread((u) => {
      if (!u[trackId]) return u
      const next = { ...u }
      delete next[trackId]
      return next
    })
    await supabase.from('track_reads').upsert({ track_id: trackId, last_read_at: now })
  }, [])

  // ---------- Meddelanden i aktivt spår ----------
  useEffect(() => {
    if (!activeId) return
    localStorage.setItem('spar.active', activeId)
    let cancelled = false
    setLoadingMessages(true)
    supabase
      .from('messages')
      .select('*')
      .eq('track_id', activeId)
      .order('created_at', { ascending: false })
      .limit(MESSAGE_LIMIT)
      .then(({ data }) => {
        if (cancelled) return
        setMessages((data || []).reverse())
        setLoadingMessages(false)
      })
    markRead(activeId)
    return () => {
      cancelled = true
    }
  }, [activeId, markRead])

  // ---------- Realtid ----------
  useEffect(() => {
    const channel = supabase
      .channel('spar')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, (payload) => {
        const active = activeIdRef.current
        const visible = document.visibilityState === 'visible'
        if (payload.eventType === 'INSERT') {
          const msg = payload.new
          setTracks((ts) =>
            ts.map((t) => (t.id === msg.track_id ? { ...t, last_message_at: msg.created_at } : t)),
          )
          if (msg.track_id === active) {
            setMessages((ms) => (ms.some((m) => m.id === msg.id) ? ms : [...ms, msg]))
            if (visible) markRead(active)
          }
          if (msg.author_id !== me.id && (msg.track_id !== active || !visible)) {
            setUnread((u) => ({ ...u, [msg.track_id]: (u[msg.track_id] || 0) + 1 }))
          }
        } else if (payload.eventType === 'UPDATE') {
          const msg = payload.new
          const old = payload.old
          setMessages((ms) => {
            let next = ms
            if (old.track_id === active && msg.track_id !== active) {
              next = ms.filter((m) => m.id !== msg.id)
            } else if (msg.track_id === active) {
              next = ms.some((m) => m.id === msg.id)
                ? ms.map((m) => (m.id === msg.id ? msg : m))
                : [...ms, msg].sort((a, b) => a.created_at.localeCompare(b.created_at))
            }
            return next
          })
        } else if (payload.eventType === 'DELETE') {
          setMessages((ms) => ms.filter((m) => m.id !== payload.old.id))
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tracks' }, (payload) => {
        if (payload.eventType === 'INSERT') {
          setTracks((ts) => (ts.some((t) => t.id === payload.new.id) ? ts : [payload.new, ...ts]))
        } else if (payload.eventType === 'UPDATE') {
          setTracks((ts) => ts.map((t) => (t.id === payload.new.id ? payload.new : t)))
        }
      })
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [me.id, markRead])

  // Markera läst när man kommer tillbaka till fliken
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'visible') markRead(activeIdRef.current)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [markRead])

  // Titel i fliken visar totala olästa
  const totalUnread = Object.values(unread).reduce((a, b) => a + b, 0)
  useEffect(() => {
    document.title = totalUnread ? `(${totalUnread}) Spår` : 'Spår'
  }, [totalUnread])

  // ---------- Åtgärder ----------
  async function createTrack(title, emoji) {
    const { data, error } = await supabase
      .from('tracks')
      .insert({ title, emoji: emoji || null })
      .select()
      .single()
    if (error) return alertError(error)
    setTracks((ts) => (ts.some((t) => t.id === data.id) ? ts : [data, ...ts]))
    selectTrack(data.id)
  }

  async function updateTrack(id, patch) {
    setTracks((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)))
    const { error } = await supabase.from('tracks').update(patch).eq('id', id)
    if (error) alertError(error)
  }

  async function sendMessage(body) {
    const { data, error } = await supabase
      .from('messages')
      .insert({ track_id: activeId, body })
      .select()
      .single()
    if (error) return alertError(error)
    setMessages((ms) => (ms.some((m) => m.id === data.id) ? ms : [...ms, data]))
    if (tracks.find((t) => t.id === activeId)?.archived) updateTrack(activeId, { archived: false })
    markRead(activeId)
  }

  async function moveMessage(msg, trackId) {
    setMessages((ms) => ms.filter((m) => m.id !== msg.id))
    const { error } = await supabase.from('messages').update({ track_id: trackId }).eq('id', msg.id)
    if (error) alertError(error)
  }

  async function deleteMessage(msg) {
    if (!confirm('Ta bort meddelandet?')) return
    setMessages((ms) => ms.filter((m) => m.id !== msg.id))
    const { error } = await supabase.from('messages').delete().eq('id', msg.id)
    if (error) alertError(error)
  }

  function selectTrack(id) {
    setActiveId(id)
    setMobileView('chat')
  }

  function alertError(error) {
    console.error(error)
    alert('Något gick fel: ' + error.message)
  }

  // ---------- Rendering ----------
  const sortedTracks = useMemo(
    () => [...tracks].sort((a, b) => b.last_message_at.localeCompare(a.last_message_at)),
    [tracks],
  )
  const openTracks = sortedTracks.filter((t) => !t.archived)
  const archivedTracks = sortedTracks.filter((t) => t.archived)
  const active = tracks.find((t) => t.id === activeId)

  if (members === null) return <div className="center-screen muted">Laddar…</div>

  if (!isMember) {
    return (
      <div className="center-screen">
        <div className="card">
          <h1>Inte inbjuden än</h1>
          <p>
            <strong>{me.email}</strong> finns inte med i listan över medlemmar. Lägg till adressen i
            tabellen <code>members</code> i Supabase.
          </p>
          <button onClick={() => supabase.auth.signOut()}>Logga ut</button>
        </div>
      </div>
    )
  }

  return (
    <div className={`app view-${mobileView}`}>
      <aside className="sidebar">
        <header className="sidebar-header">
          <div className="logo">
            <span className="logo-mark" />
            <div>
              <h1>Spår</h1>
              <div className="muted small">med {other?.display_name || '…'}</div>
            </div>
          </div>
          <button className="ghost small" onClick={() => supabase.auth.signOut()} title="Logga ut">
            Logga ut
          </button>
        </header>

        <NewTrack onCreate={createTrack} />

        <nav className="track-list">
          {openTracks.map((t) => (
            <TrackItem
              key={t.id}
              track={t}
              active={t.id === activeId}
              unread={unread[t.id]}
              onClick={() => selectTrack(t.id)}
            />
          ))}
          {archivedTracks.length > 0 && (
            <>
              <button className="archived-toggle" onClick={() => setShowArchived((s) => !s)}>
                {showArchived ? '▾' : '▸'} Avslutade spår ({archivedTracks.length})
              </button>
              {showArchived &&
                archivedTracks.map((t) => (
                  <TrackItem
                    key={t.id}
                    track={t}
                    active={t.id === activeId}
                    unread={unread[t.id]}
                    onClick={() => selectTrack(t.id)}
                  />
                ))}
            </>
          )}
        </nav>
      </aside>

      <main className="conversation">
        {active ? (
          <>
            <TrackHeader
              track={active}
              onBack={() => setMobileView('list')}
              onUpdate={(patch) => updateTrack(active.id, patch)}
              backUnread={totalUnread - (unread[active.id] || 0)}
            />
            <MessageList
              messages={messages}
              loading={loadingMessages}
              myId={me.id}
              nameFor={nameFor}
              tracks={openTracks.filter((t) => t.id !== active.id)}
              onMove={moveMessage}
              onDelete={deleteMessage}
            />
            <Composer key={active.id} trackTitle={active.title} onSend={sendMessage} />
          </>
        ) : (
          <div className="center-screen muted">Välj eller skapa ett spår</div>
        )}
      </main>
    </div>
  )
}

function TrackItem({ track, active, unread, onClick }) {
  return (
    <button className={`track-item ${active ? 'active' : ''} ${unread ? 'has-unread' : ''}`} onClick={onClick}>
      <span className="track-emoji">{track.emoji || '#'}</span>
      <span className="track-title">{track.title}</span>
      <span className="track-meta">
        {unread ? <span className="badge">{unread}</span> : <span className="muted small">{relative(track.last_message_at)}</span>}
      </span>
    </button>
  )
}

function NewTrack({ onCreate }) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [emoji, setEmoji] = useState('')

  function submit(e) {
    e.preventDefault()
    const t = title.trim()
    if (!t) return
    onCreate(t, emoji.trim())
    setTitle('')
    setEmoji('')
    setOpen(false)
  }

  if (!open) {
    return (
      <button className="new-track-btn" onClick={() => setOpen(true)}>
        + Nytt spår
      </button>
    )
  }
  return (
    <form className="new-track-form" onSubmit={submit}>
      <input
        className="emoji-input"
        value={emoji}
        onChange={(e) => setEmoji(e.target.value)}
        placeholder="🙂"
        maxLength={4}
        aria-label="Emoji"
      />
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="T.ex. Semesterresan"
        maxLength={80}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      />
      <button className="primary" type="submit">
        Skapa
      </button>
    </form>
  )
}

function TrackHeader({ track, onBack, onUpdate, backUnread }) {
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(track.title)

  useEffect(() => {
    setTitle(track.title)
    setEditing(false)
  }, [track.id, track.title])

  function save(e) {
    e.preventDefault()
    const t = title.trim()
    if (t && t !== track.title) onUpdate({ title: t })
    setEditing(false)
  }

  return (
    <header className="track-header">
      <button className="ghost back-btn" onClick={onBack} aria-label="Tillbaka">
        ‹{backUnread > 0 && <span className="badge">{backUnread}</span>}
      </button>
      <span className="track-emoji large">{track.emoji || '#'}</span>
      {editing ? (
        <form onSubmit={save} className="rename-form">
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onBlur={save} maxLength={80} />
        </form>
      ) : (
        <h2 onDoubleClick={() => setEditing(true)} title="Dubbelklicka för att byta namn">
          {track.title}
          {track.archived && <span className="pill">avslutat</span>}
        </h2>
      )}
      <div className="header-actions">
        <button className="ghost small" onClick={() => setEditing(true)}>
          Byt namn
        </button>
        <button className="ghost small" onClick={() => onUpdate({ archived: !track.archived })}>
          {track.archived ? 'Öppna igen' : 'Avsluta spår'}
        </button>
      </div>
    </header>
  )
}

function MessageList({ messages, loading, myId, nameFor, tracks, onMove, onDelete }) {
  const endRef = useRef(null)
  const listRef = useRef(null)
  const lastCount = useRef(0)

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 200
    const grew = messages.length > lastCount.current
    if (lastCount.current === 0 || (grew && nearBottom) || messages[messages.length - 1]?.author_id === myId) {
      endRef.current?.scrollIntoView({ block: 'end' })
    }
    lastCount.current = messages.length
  }, [messages, myId])

  if (loading && messages.length === 0) return <div className="messages center-screen muted">Laddar…</div>

  if (messages.length === 0) {
    return (
      <div className="messages center-screen muted">
        <p>Inga meddelanden i det här spåret än.</p>
      </div>
    )
  }

  let lastDay = null
  let lastAuthor = null
  let lastTime = 0
  return (
    <div className="messages" ref={listRef}>
      {messages.map((m) => {
        const day = new Date(m.created_at).toDateString()
        const showDay = day !== lastDay
        const t = new Date(m.created_at).getTime()
        const grouped = !showDay && lastAuthor === m.author_id && t - lastTime < 5 * 60 * 1000
        lastDay = day
        lastAuthor = m.author_id
        lastTime = t
        const mine = m.author_id === myId
        return (
          <div key={m.id}>
            {showDay && <div className="day-sep"><span>{formatDay(m.created_at)}</span></div>}
            <Message
              msg={m}
              mine={mine}
              grouped={grouped}
              name={nameFor(m.author_email)}
              tracks={tracks}
              onMove={onMove}
              onDelete={onDelete}
            />
          </div>
        )
      })}
      <div ref={endRef} />
    </div>
  )
}

function Message({ msg, mine, grouped, name, tracks, onMove, onDelete }) {
  const [moving, setMoving] = useState(false)
  return (
    <div className={`msg ${mine ? 'mine' : 'theirs'} ${grouped ? 'grouped' : ''}`}>
      {!grouped && (
        <div className="msg-meta">
          <span className="msg-author">{mine ? 'Du' : name}</span>
          <span className="muted small">{formatTime(msg.created_at)}</span>
        </div>
      )}
      <div className="msg-row">
        <div className="bubble" title={formatTime(msg.created_at)}>
          {msg.body}
        </div>
        <div className="msg-actions">
          {moving ? (
            <select
              autoFocus
              defaultValue=""
              onBlur={() => setMoving(false)}
              onChange={(e) => {
                if (e.target.value) onMove(msg, e.target.value)
                setMoving(false)
              }}
            >
              <option value="" disabled>
                Flytta till…
              </option>
              {tracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.emoji ? `${t.emoji} ` : ''}
                  {t.title}
                </option>
              ))}
            </select>
          ) : (
            <>
              {tracks.length > 0 && (
                <button className="ghost tiny" onClick={() => setMoving(true)} title="Flytta till annat spår">
                  ⇄
                </button>
              )}
              {mine && (
                <button className="ghost tiny" onClick={() => onDelete(msg)} title="Ta bort">
                  ✕
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function Composer({ trackTitle, onSend }) {
  const [text, setText] = useState('')
  const ref = useRef(null)

  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) ref.current?.focus()
  }, [])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 160) + 'px'
  }, [text])

  function send() {
    const body = text.trim()
    if (!body) return
    onSend(body)
    setText('')
  }

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
    >
      <textarea
        ref={ref}
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
        }}
        placeholder={`Skriv i ${trackTitle}…`}
      />
      <button className="primary" type="submit" disabled={!text.trim()}>
        Skicka
      </button>
    </form>
  )
}
