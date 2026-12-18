import { useState } from 'react'
import { supabase } from './supabase.js'

export default function Login() {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState('idle') // idle | sending | sent | error
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    setStatus('sending')
    const redirectTo = window.location.origin + window.location.pathname
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: redirectTo },
    })
    if (error) {
      setError(error.message)
      setStatus('error')
    } else {
      setStatus('sent')
    }
  }

  return (
    <div className="center-screen">
      <form className="card" onSubmit={submit}>
        <div className="logo">
          <span className="logo-mark" />
          <h1>Växeln hallå</h1>
        </div>
        <p className="muted">En chatt där ni kan ha flera samtal igång samtidigt.</p>
        {status === 'sent' ? (
          <p>
            Kolla din mejl! Vi har skickat en inloggningslänk till <strong>{email}</strong>.
          </p>
        ) : (
          <>
            <label htmlFor="email">Mejladress</label>
            <input
              id="email"
              type="email"
              required
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="du@example.com"
            />
            <button className="primary" disabled={status === 'sending'}>
              {status === 'sending' ? 'Skickar…' : 'Skicka inloggningslänk'}
            </button>
            {status === 'error' && <p className="error">{error}</p>}
          </>
        )}
      </form>
    </div>
  )
}
