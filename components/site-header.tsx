'use client'

import { LogOut, UserRound } from 'lucide-react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { ThemeToggle } from '@/components/theme-toggle'
import { LiveStatus } from '@/components/live-status'

interface SiteHeaderProps {
  lastUpdate: number | null
  hasError: boolean
  onExitApp?: () => void
  onAccountClick?: () => void
  accountActive?: boolean
}

export function SiteHeader({ lastUpdate, hasError, onExitApp, onAccountClick, accountActive = false }: SiteHeaderProps) {
  return (
    <header className="mobile-site-header sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur-xl">
      <div className="mobile-site-header-inner mx-auto flex h-14 w-full max-w-[1200px] items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <img src="/ai-crypto-analyst-logo.png" alt="AI Crypto Analyst" width={40} height={40} className="h-9 w-9 shrink-0 rounded-lg object-cover shadow-sm" />
          <div className="min-w-0 leading-tight">
            <div className="truncate font-display text-sm font-semibold tracking-tight">AI Crypto Analyst</div>
            <div className="hidden text-[10px] text-muted-foreground sm:block">Технический анализ · Этап 1</div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <LiveStatus lastUpdate={lastUpdate} error={hasError} />
          {onExitApp && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mobile-exit-header-button h-10 w-10 p-0 min-[390px]:w-auto min-[390px]:px-3"
              onClick={onExitApp}
              aria-label="Выйти из приложения"
              title="Выйти из приложения"
            >
              <LogOut className="h-[18px] w-[18px]" />
              <span className="hidden text-xs font-semibold min-[390px]:inline">Выйти</span>
            </Button>
          )}
          {onAccountClick ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={`mobile-account-button h-10 w-10 p-0 min-[390px]:w-auto min-[390px]:px-3 ${accountActive ? 'is-active' : ''}`}
              onClick={onAccountClick}
              aria-label="Открыть аккаунт"
              aria-current={accountActive ? 'page' : undefined}
              title="Аккаунт"
            >
              <UserRound className="h-[18px] w-[18px]" />
              <span className="hidden text-xs font-semibold min-[390px]:inline">Аккаунт</span>
            </Button>
          ) : (
            <Button asChild variant="ghost" size="sm" className="mobile-account-button h-10 w-10 p-0 min-[390px]:w-auto min-[390px]:px-3">
              <Link href="/settings/arbitrage-credentials" aria-label="Аккаунт" title="Аккаунт">
                <UserRound className="h-[18px] w-[18px]" />
                <span className="hidden text-xs font-semibold min-[390px]:inline">Аккаунт</span>
              </Link>
            </Button>
          )}
          <ThemeToggle />
        </div>
      </div>
    </header>
  )
}
