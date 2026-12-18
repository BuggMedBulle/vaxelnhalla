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
  }

  function alertError(error) {
    console.error(error)
    alert('Något gick fel: ' + error.message)
  }

  // ---------- Rendering ----------
  // Flikarna ligger i en stabil ordning (skapelseordning) så att de inte hoppar runt.
  const orderedTracks = useMemo(
    () => [...tracks].sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [tracks],
  )
  const openTracks = orderedTracks.filter((t) => !t.archived)
  const archivedTracks = orderedTracks.filter((t) => t.archived)
  const active = tracks.find((t) => t.id === activeId)
  const tabOrder = active?.archived ? [...openTracks, active] : openTracks

  // ---------- Svep mellan spår (mobil) ----------
  const touch = useRef(null)
  const [slide, setSlide] = useState(null) // 'from-right' | 'from-left' | null

  function onTouchStart(e) {
    if (e.touches.length !== 1) return
    const t = e.touches[0]
    touch.current = { x: t.clientX, y: t.clientY, time: Date.now() }
  }

  function onTouchEnd(e) {
    const start = touch.current
    touch.current = null
    if (!start || !active) return
    const t = e.changedTouches[0]
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    const fast = Date.now() - start.time < 600
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5 || !fast) return
    const i = tabOrder.findIndex((x) => x.id === active.id)
    const next = dx < 0 ? tabOrder[i + 1] : tabOrder[i - 1]
    if (!next) return
    setSlide(dx < 0 ? 'from-right' : 'from-left')
    selectTrack(next.id)
  }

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
    <div className="app">
      <header className="topbar">
        <div className="logo">
          <span className="logo-mark" />
          <h1>Spår</h1>
          <span className="muted small">med {other?.display_name || '…'}</span>
        </div>
        <button className="ghost small" onClick={() => supabase.auth.signOut()}>
          Logga ut
        </button>
      </header>

      <TrackTabs
        openTracks={openTracks}
        archivedTracks={archivedTracks}
        active={active}
        unread={unread}
        onSelect={selectTrack}
        onCreate={createTrack}
        onUpdate={updateTrack}
      />

      <main
        className={`conversation ${slide ? 'slide-' + slide : ''}`}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onAnimationEnd={() => setSlide(null)}
      >
        {active ? (
          <>
            {active.archived && (
              <div className="archived-banner">
                Det här spåret är avslutat.{' '}
                <button className="link" onClick={() => updateTrack(active.id, { archived: false })}>
                  Öppna igen
                </button>
              </div>
            )}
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

// Stänger en meny när man klickar utanför den.
function useOutsideClose(open, close) {
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    function onDown(e) {
      if (ref.current && !ref.current.contains(e.target)) close()
    }
    function onKey(e) {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, close])
  return ref
}

function TrackTabs({ openTracks, archivedTracks, active, unread, onSelect, onCreate, onUpdate }) {
  const [menu, setMenu] = useState(null) // null | 'track' | 'new' | 'archived'
  const [renaming, setRenaming] = useState(false)
  const closeMenu = useCallback(() => setMenu(null), [])
  const menuRef = useOutsideClose(menu !== null, closeMenu)
  const scrollRef = useRef(null)

  // Visa alltid aktiv flik, även om den är avslutad
  const tabs = active?.archived ? [...openTracks, active] : openTracks
  const archivedUnread = archivedTracks.reduce((n, t) => n + (unread[t.id] || 0), 0)

  useEffect(() => {
    const el = scrollRef.current?.querySelector('.tab.active')
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [active?.id])

  useEffect(() => {
    setRenaming(false)
  }, [active?.id])

  return (
    <div className="tabbar" ref={menuRef}>
      <nav className="tabs" ref={scrollRef} role="tablist">
        {tabs.map((t) => {
          const isActive = t.id === active?.id
          if (isActive && renaming) {
            return (
              <RenameTab
                key={t.id}
                track={t}
                onDone={(title) => {
                  if (title && title !== t.title) onUpdate(t.id, { title })
                  setRenaming(false)
                }}
              />
            )
          }
          return (
            <div
              key={t.id}
              className={`tab ${isActive ? 'active' : ''} ${unread[t.id] ? 'has-unread' : ''} ${t.archived ? 'archived' : ''}`}
            >
              <button
                className="tab-main"
                role="tab"
                aria-selected={isActive}
                onClick={() => (isActive ? setMenu(menu === 'track' ? null : 'track') : onSelect(t.id))}
                onDoubleClick={() => isActive && setRenaming(true)}
                title={t.title}
              >
                {t.emoji && <span className="tab-emoji">{t.emoji}</span>}
                <span className="tab-title">{t.title}</span>
                {unread[t.id] ? <span className="badge">{unread[t.id]}</span> : null}
                {isActive && <span className="tab-caret">▾</span>}
              </button>
            </div>
          )
        })}
      </nav>

      <div className="tab-actions">
        <button
          className={`tab-icon ${menu === 'new' ? 'on' : ''}`}
          onClick={() => setMenu(menu === 'new' ? null : 'new')}
          title="Nytt spår"
          aria-label="Nytt spår"
        >
          +
        </button>
        {archivedTracks.length > 0 && (
          <button
            className={`tab-icon ${menu === 'archived' ? 'on' : ''}`}
            onClick={() => setMenu(menu === 'archived' ? null : 'archived')}
            title="Avslutade spår"
            aria-label="Avslutade spår"
          >
            ⋯{archivedUnread > 0 && <span className="dot" />}
          </button>
        )}
      </div>

      {menu === 'track' && active && (
        <div className="popover popover-left">
          <button
            onClick={() => {
              setMenu(null)
              setRenaming(true)
            }}
          >
            Byt namn
          </button>
          <button
            onClick={() => {
              setMenu(null)
              onUpdate(active.id, { archived: !active.archived })
            }}
          >
            {active.archived ? 'Öppna spåret igen' : 'Avsluta spåret'}
          </button>
        </div>
      )}

      {menu === 'new' && (
        <div className="popover popover-right">
          <NewTrackForm
            onCreate={(title, emoji) => {
              setMenu(null)
              onCreate(title, emoji)
            }}
          />
        </div>
      )}

      {menu === 'archived' && (
        <div className="popover popover-right">
          <div className="popover-label">Avslutade spår</div>
          {archivedTracks.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setMenu(null)
                onSelect(t.id)
              }}
            >
              <span>
                {t.emoji ? `${t.emoji} ` : ''}
                {t.title}
              </span>
              {unread[t.id] ? <span className="badge">{unread[t.id]}</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function RenameTab({ track, onDone }) {
  const [title, setTitle] = useState(track.title)
  return (
    <form
      className="tab active renaming"
      onSubmit={(e) => {
        e.preventDefault()
        onDone(title.trim())
      }}
    >
      {track.emoji && <span className="tab-emoji">{track.emoji}</span>}
      <input
        autoFocus
        value={title}
        maxLength={80}
        size={Math.max(6, title.length)}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => onDone(title.trim())}
        onKeyDown={(e) => e.key === 'Escape' && onDone(track.title)}
      />
    </form>
  )
}

function NewTrackForm({ onCreate }) {
  const [title, setTitle] = useState('')
  const [emoji, setEmoji] = useState('')

  function submit(e) {
    e.preventDefault()
    const t = title.trim()
    if (t) onCreate(t, emoji.trim())
  }

  return (
    <form className="new-track-form" onSubmit={submit}>
      <div className="popover-label">Nytt spår</div>
      <div className="row">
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
        />
      </div>
      <button className="primary" type="submit" disabled={!title.trim()}>
        Skapa spår
      </button>
    </form>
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
