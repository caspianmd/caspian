import { useId } from 'react'
import { LogoWordmark } from './Logo'

/** A quiet tide, built as vector shapes so it stays crisp at any window size. */
export function WaterWave({ compact = false }: { compact?: boolean }): JSX.Element {
  const id = useId().replace(/:/g, '')
  return (
    <div className={`water-wave${compact ? ' water-wave--compact' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 320 100" fill="none" focusable="false">
        <defs>
          <linearGradient id={`${id}-water`} x1="160" y1="28" x2="160" y2="100" gradientUnits="userSpaceOnUse">
            <stop stopColor="var(--cyan)" stopOpacity=".46" />
            <stop offset="1" stopColor="var(--cyan-deep)" stopOpacity=".04" />
          </linearGradient>
          <linearGradient id={`${id}-fade`} x1="0" y1="0" x2="320" y2="0" gradientUnits="userSpaceOnUse">
            <stop stopColor="white" stopOpacity="0" /><stop offset=".16" stopColor="white" /><stop offset=".84" stopColor="white" /><stop offset="1" stopColor="white" stopOpacity="0" />
          </linearGradient>
          <mask id={`${id}-mask`}><rect width="320" height="100" fill={`url(#${id}-fade)`} /></mask>
        </defs>
        <g mask={`url(#${id}-mask)`}>
          <g className="water-wave__back">
            <path d="M-160 46 C-120 22 -80 22 -40 46 S40 70 80 46 S160 22 200 46 S280 70 320 46 S400 22 440 46 S520 70 560 46 V110 H-160 Z" fill="var(--cyan)" opacity=".11" />
          </g>
          <g className="water-wave__front">
            <path d="M-160 52 C-120 72 -80 72 -40 52 S40 32 80 52 S160 72 200 52 S280 32 320 52 S400 72 440 52 S520 32 560 52 V110 H-160 Z" fill={`url(#${id}-water)`} />
            <path d="M-160 52 C-120 72 -80 72 -40 52 S40 32 80 52 S160 72 200 52 S280 32 320 52 S400 72 440 52 S520 32 560 52" stroke="var(--cyan-bright)" strokeWidth="1.4" opacity=".8" />
          </g>
        </g>
      </svg>
    </div>
  )
}

export function LoadingScreen(): JSX.Element {
  return (
    <main className="welcome-screen drag-region" role="status" aria-live="polite">
      <div className="loading-screen__content">
        <LogoWordmark size={34} stacked />
        <WaterWave />
        <h1 className="loading-screen__title">A little space for your next idea.</h1>
        <p className="loading-screen__detail">Opening your folder…</p>
      </div>
    </main>
  )
}
