import { useEffect, useState } from 'react'
import { isConfigured, supabase } from './supabase.js'
import Login from './Login.jsx'
import Chat from './Chat.jsx'

export default function App() {
  const [session, setSession] = useState(undefined)

  useEffect(() => {
    if (!isConfigured) return
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  if (!isConfigured) {
    return (
      <div className="center-screen">
        <div className="card">
          <h1>Växeln hallå</h1>
          <p>
            Supabase är inte konfigurerat. Sätt <code>VITE_SUPABASE_URL</code> och{' '}
            <code>VITE_SUPABASE_ANON_KEY</code> (se README).
          </p>
        </div>
      </div>
    )
  }

  if (session === undefined) return <div className="center-screen muted">Laddar…</div>
  if (!session) return <Login />
  return <Chat session={session} />
}
