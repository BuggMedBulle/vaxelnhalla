import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from './supabase.js'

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

function loadJSON(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback
  } catch {
    return fallback
  }
}

function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignorera */
  }
}

function partnerOf(conv, myEmail) {
  return conv.member_a === myEmail ? conv.member_b : conv.member_a
}

export default function Chat({ session }) {
  const me = session.user
  const myEmail = me.email.toLowerCase()

  const [members, setMembers] = useState(null) // null = laddar
  const [conversations, setConversations] = useState([])
  const [tracks, setTracks] = useState([]) // alla spår i alla mina chattar
  const [unread, setUnread] = useState({}) // track_id -> antal
  const [person, setPerson] = useState(() => localStorage.getItem('spar.person') || null)
  const [activeId, setActiveId] = useState(null) // aktivt spår
  const [messages, setMessages] = useState([])
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [mobileView, setMobileView] = useState(() => (localStorage.getItem('spar.person') ? 'chat' : 'list'))
  const [opening, setOpening] = useState(false)

  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId

  const nameFor = useCallback(
    (email) => members?.find((x) => x.email === (email || '').toLowerCase())?.display_name || email,
    [members],
  )

  const isMember = members?.some((m) => m.email === myEmail)
  const conv = conversations.find((c) => partnerOf(c, myEmail) === person) || null

  const fetchConversations = useCallback(async () => {
    const { data } = await supabase.from('conversations').select('*')
    setConversations(data || [])
    return data || []
  }, [])

  // ---------- Initial laddning ----------
  useEffect(() => {
    let cancelled = false
    async function load() {
      const [{ data: mem }, { data: cv }, { data: tr }, { data: rd }] = await Promise.all([
        supabase.from('members').select('*').order('display_name'),
        supabase.from('conversations').select('*'),
        supabase.from('tracks').select('*'),
        supabase.from('track_reads').select('*'),
      ])
      if (cancelled) return
      setMembers(mem || [])
      setConversations(cv || [])
      const list = tr || []
      setTracks(list)
      setPerson((p) => {
        const others = (mem || []).filter((m) => m.email !== myEmail)
        if (p && others.some((m) => m.email === p)) return p
        if (others.length === 1) return others[0].email
        return null
      })

      // Räkna olästa för spår med nyare aktivitet än senaste läsning
      const readMap = Object.fromEntries((rd || []).map((r) => [r.track_id, r.last_read_at]))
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

  // ---------- Öppna chatten med vald person ----------
  useEffect(() => {
    if (!person || members === null) return
    localStorage.setItem('spar.person', person)
    if (conv) return
    let cancelled = false
    setOpening(true)
    supabase.rpc('open_conversation', { other_email: person }).then(async ({ data, error }) => {
      if (cancelled) return
      if (error) {
        console.error(error)
        setOpening(false)
        return
      }
      const { data: tr } = await supabase.from('tracks').select('*').eq('conversation_id', data.id)
      if (cancelled) return
      setConversations((cs) => (cs.some((c) => c.id === data.id) ? cs : [...cs, data]))
      setTracks((ts) => [...ts.filter((t) => t.conversation_id !== data.id), ...(tr || [])])
      setOpening(false)
    })
    return () => {
      cancelled = true
    }
  }, [person, conv, members])

  // Spår i aktiv chatt, i stabil ordning
  const convTracks = useMemo(
    () =>
      tracks
        .filter((t) => t.conversation_id === conv?.id)
        .sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [tracks, conv?.id],
  )
  const openTracks = convTracks.filter((t) => !t.archived)
  const archivedTracks = convTracks.filter((t) => t.archived)

  // Välj spår när chatten byts: senast använda spåret i den chatten, annars det första
  useEffect(() => {
    if (!conv) {
      setActiveId(null)
      return
    }
    setActiveId((cur) => {
      if (cur && convTracks.some((t) => t.id === cur)) return cur
      const remembered = loadJSON('spar.tracks', {})[conv.id]
      if (remembered && convTracks.some((t) => t.id === remembered)) return remembered
      return (openTracks[0] || convTracks[0])?.id || null
    })
  }, [conv, convTracks, openTracks])

  const active = convTracks.find((t) => t.id === activeId)
  const tabOrder = active?.archived ? [...openTracks, active] : openTracks

  // ---------- Markera som läst ----------
  const markRead = useCallback(async (trackId) => {
    if (!trackId) return
    const now = new Date().toISOString()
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
    if (!activeId) {
      setMessages([])
      return
    }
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

  // Kom ihåg senaste spåret per chatt
  useEffect(() => {
    if (!conv || !activeId) return
    saveJSON('spar.tracks', { ...loadJSON('spar.tracks', {}), [conv.id]: activeId })
  }, [conv, activeId])

  // ---------- Realtid ----------
  useEffect(() => {
    const channel = supabase
      .channel('spar')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, (payload) => {
        const current = activeIdRef.current
        const visible = document.visibilityState === 'visible'
        if (payload.eventType === 'INSERT') {
          const msg = payload.new
          setTracks((ts) =>
            ts.map((t) => (t.id === msg.track_id ? { ...t, last_message_at: msg.created_at } : t)),
          )
          if (msg.track_id === current) {
            setMessages((ms) => (ms.some((m) => m.id === msg.id) ? ms : [...ms, msg]))
            if (visible) markRead(current)
          }
          if (msg.author_id !== me.id && (msg.track_id !== current || !visible)) {
            setUnread((u) => ({ ...u, [msg.track_id]: (u[msg.track_id] || 0) + 1 }))
          }
        } else if (payload.eventType === 'UPDATE') {
          const msg = payload.new
          const old = payload.old
          setMessages((ms) => {
            if (old.track_id === current && msg.track_id !== current) return ms.filter((m) => m.id !== msg.id)
            if (msg.track_id === current) {
              return ms.some((m) => m.id === msg.id)
                ? ms.map((m) => (m.id === msg.id ? msg : m))
                : [...ms, msg].sort((a, b) => a.created_at.localeCompare(b.created_at))
            }
            return ms
          })
        } else if (payload.eventType === 'DELETE') {
          setMessages((ms) => ms.filter((m) => m.id !== payload.old.id))
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tracks' }, (payload) => {
        if (payload.eventType === 'INSERT') {
          setTracks((ts) => (ts.some((t) => t.id === payload.new.id) ? ts : [...ts, payload.new]))
          // Någon kan ha startat en ny chatt med mig
          setConversations((cs) => {
            if (!cs.some((c) => c.id === payload.new.conversation_id)) fetchConversations()
            return cs
          })
        } else if (payload.eventType === 'UPDATE') {
          setTracks((ts) => ts.map((t) => (t.id === payload.new.id ? payload.new : t)))
        }
      })
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [me.id, markRead, fetchConversations])

  // Markera läst när man kommer tillbaka till fliken
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'visible') markRead(activeIdRef.current)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [markRead])

  // Titel i webbläsarfliken visar totala olästa
  const totalUnread = Object.values(unread).reduce((a, b) => a + b, 0)
  useEffect(() => {
    document.title = totalUnread ? `(${totalUnread}) Växeln hallå` : 'Växeln hallå'
  }, [totalUnread])

  // ---------- Åtgärder ----------
  async function createTrack(title) {
    if (!conv) return
    const { data, error } = await supabase
      .from('tracks')
      .insert({ title, conversation_id: conv.id })
      .select()
      .single()
    if (error) return alertError(error)
    setTracks((ts) => (ts.some((t) => t.id === data.id) ? ts : [...ts, data]))
    setActiveId(data.id)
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
    setTracks((ts) => ts.map((t) => (t.id === activeId ? { ...t, last_message_at: data.created_at } : t)))
    if (active?.archived) updateTrack(activeId, { archived: false })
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

  function selectPerson(email) {
    if (email !== person) {
      setActiveId(null)
      setMessages([])
      setPerson(email)
    }
    setMobileView('chat')
  }

  function alertError(error) {
    console.error(error)
    alert('Något gick fel: ' + error.message)
  }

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
    step(dx < 0 ? 1 : -1)
  }

  function step(dir) {
    const i = tabOrder.findIndex((x) => x.id === active?.id)
    const next = tabOrder[i + dir]
    if (!next) return
    setSlide(dir > 0 ? 'from-right' : 'from-left')
    setActiveId(next.id)
  }

  // ---------- Personlistan ----------
  const people = useMemo(() => {
    if (!members) return []
    return members
      .filter((m) => m.email !== myEmail)
      .map((m) => {
        const c = conversations.find((x) => partnerOf(x, myEmail) === m.email)
        const ts = c ? tracks.filter((t) => t.conversation_id === c.id) : []
        const lastAt = ts.reduce((max, t) => (t.last_message_at > max ? t.last_message_at : max), '')
        const unreadCount = ts.reduce((n, t) => n + (unread[t.id] || 0), 0)
        return { ...m, lastAt, unreadCount, trackCount: ts.filter((t) => !t.archived).length }
      })
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.display_name.localeCompare(b.display_name, 'sv'))
  }, [members, conversations, tracks, unread, myEmail])

  const unreadElsewhere = people.filter((p) => p.email !== person).reduce((n, p) => n + p.unreadCount, 0)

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
            <h1>Växeln hallå</h1>
          </div>
          <button className="ghost small" onClick={() => supabase.auth.signOut()}>
            Logga ut
          </button>
        </header>
        <nav className="people">
          {people.length === 0 && (
            <p className="muted small empty-people">
              Inga andra medlemmar än. Lägg till fler i tabellen <code>members</code>.
            </p>
          )}
          {people.map((p) => (
            <button
              key={p.email}
              className={`person ${p.email === person ? 'active' : ''} ${p.unreadCount ? 'has-unread' : ''}`}
              onClick={() => selectPerson(p.email)}
            >
              <span className="avatar" aria-hidden="true">
                {p.display_name.slice(0, 1).toUpperCase()}
              </span>
              <span className="person-text">
                <span className="person-name">{p.display_name}</span>
                <span className="person-meta">
                  {p.trackCount ? `${p.trackCount} spår` : 'Ny chatt'}
                  {p.lastAt ? ` · ${relative(p.lastAt)}` : ''}
                </span>
              </span>
              {p.unreadCount > 0 && <span className="badge">{p.unreadCount}</span>}
            </button>
          ))}
        </nav>
      </aside>

      <section className="chat-column">
        {person ? (
          <>
            <Header
              otherName={nameFor(person)}
              tabOrder={tabOrder}
              archivedTracks={archivedTracks}
              active={active}
              unread={unread}
              unreadElsewhere={unreadElsewhere}
              onBack={() => setMobileView('list')}
              onStep={step}
              onSelect={setActiveId}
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
                <div className="center-screen muted">{opening ? 'Öppnar chatten…' : 'Laddar…'}</div>
              )}
            </main>
          </>
        ) : (
          <div className="center-screen muted">Välj någon att chatta med</div>
        )}
      </section>
    </div>
  )
}

function relative(iso) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000
  if (diff < 60) return 'nyss'
  if (diff < 3600) return `${Math.floor(diff / 60)} min`
  if (diff < 86400) return `${Math.floor(diff / 3600)} h`
  return new Date(iso).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' })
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

function Header({
  otherName,
  tabOrder,
  archivedTracks,
  active,
  unread,
  unreadElsewhere,
  onBack,
  onStep,
  onSelect,
  onCreate,
  onUpdate,
}) {
  const [menu, setMenu] = useState(null) // null | 'track' | 'new' | 'archived'
  const [renaming, setRenaming] = useState(false)
  const closeMenu = useCallback(() => setMenu(null), [])
  const menuRef = useOutsideClose(menu !== null, closeMenu)

  const i = tabOrder.findIndex((t) => t.id === active?.id)
  const prev = i > 0 ? tabOrder[i - 1] : null
  const next = i >= 0 && i < tabOrder.length - 1 ? tabOrder[i + 1] : null
  const unreadBefore = tabOrder.slice(0, Math.max(i, 0)).some((t) => unread[t.id])
  const unreadAfter = tabOrder.slice(i + 1).some((t) => unread[t.id])
  const archivedUnread = archivedTracks.some((t) => unread[t.id])

  useEffect(() => {
    setRenaming(false)
    setMenu((m) => (m === 'track' ? null : m))
  }, [active?.id])

  const toggle = (name) => setMenu((m) => (m === name ? null : name))

  return (
    <div className="header" ref={menuRef}>
      <header className="topbar">
        <div className="chat-with">
          <button className="icon-btn back-btn" onClick={onBack} aria-label="Alla chattar">
            ‹{unreadElsewhere > 0 && <span className="dot" />}
          </button>
          <span className="avatar small" aria-hidden="true">
            {(otherName || '?').slice(0, 1).toUpperCase()}
          </span>
          <h1>{otherName}</h1>
        </div>
        <div className="topbar-actions">
          <button
            className={`icon-btn ${menu === 'new' ? 'on' : ''}`}
            onClick={() => toggle('new')}
            title="Nytt spår"
            aria-label="Nytt spår"
          >
            +
          </button>
          {archivedTracks.length > 0 && (
            <button
              className={`icon-btn ${menu === 'archived' ? 'on' : ''}`}
              onClick={() => toggle('archived')}
              title="Avslutade spår"
              aria-label="Avslutade spår"
            >
              ⋯{archivedUnread && <span className="dot" />}
            </button>
          )}
        </div>
      </header>

      {active && (
        <nav className="switcher" aria-label="Spår">
          <div className="side left">
            {prev && (
              <button onClick={() => onStep(-1)} title={prev.title}>
                <span className="chev">‹</span>
                <span className="side-title">{prev.title}</span>
                {unreadBefore && <span className="dot" />}
              </button>
            )}
          </div>

          <div className="current">
            {renaming ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  e.currentTarget.querySelector('input').blur()
                }}
              >
                <input
                  autoFocus
                  defaultValue={active.title}
                  maxLength={80}
                  onBlur={(e) => {
                    const t = e.target.value.trim()
                    if (t && t !== active.title) onUpdate(active.id, { title: t })
                    setRenaming(false)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.target.value = active.title
                      e.target.blur()
                    }
                  }}
                />
              </form>
            ) : (
              <button
                key={active.id}
                className={`current-title ${active.archived ? 'archived' : ''}`}
                onClick={() => toggle('track')}
                onDoubleClick={() => setRenaming(true)}
                title="Spårmeny"
              >
                {active.title}
              </button>
            )}
            {tabOrder.length > 1 && (
              <div className="dots" aria-hidden="true">
                {tabOrder.map((t) => (
                  <span
                    key={t.id}
                    className={`${t.id === active.id ? 'on' : ''} ${unread[t.id] ? 'unread' : ''}`}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="side right">
            {next && (
              <button onClick={() => onStep(1)} title={next.title}>
                {unreadAfter && <span className="dot" />}
                <span className="side-title">{next.title}</span>
                <span className="chev">›</span>
              </button>
            )}
          </div>
        </nav>
      )}

      {menu === 'track' && active && (
        <div className="popover popover-center">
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
              <span>{t.title}</span>
              {unread[t.id] ? <span className="badge">{unread[t.id]}</span> : null}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function NewTrackForm({ onCreate }) {
  const [title, setTitle] = useState('')

  function submit(e) {
    e.preventDefault()
    const t = title.trim()
    if (t) onCreate(t)
  }

  return (
    <form className="new-track-form" onSubmit={submit}>
      <div className="popover-label">Nytt spår</div>
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="T.ex. Semesterresan"
        maxLength={80}
      />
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
