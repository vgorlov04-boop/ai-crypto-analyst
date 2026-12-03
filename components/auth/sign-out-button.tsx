'use client'

import { useState } from 'react'
import { signOut } from 'next-auth/react'

export function SignOutButton() {
  const [busy, setBusy] = useState(false)

  const handleSignOut = async () => {
    setBusy(true)
    try {
      await signOut({ redirectTo: '/login' })
    } catch {
      setBusy(false)
    }
  }

  return <button type="button" disabled={busy} onClick={() => void handleSignOut()} className="min-h-10 rounded-md border border-slate-600 px-4 text-sm text-slate-100 hover:bg-slate-800 disabled:opacity-60">
    {busy ? 'Выход…' : 'Выйти'}
  </button>
}
