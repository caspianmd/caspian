import logoUrl from '../assets/logo.png'

/** Source image is 548x456 (a wave-styled "C" mark, teal on transparent) — kept at
 *  its true aspect ratio everywhere rather than squashed into a square. */
const LOGO_ASPECT = 548 / 456

interface LogoMarkProps {
  size?: number
  className?: string
}

/** The Caspian mark: a wave-styled "C". `size` is the rendered height; width
 *  follows the source image's true aspect ratio. */
export function LogoMark({ size = 28, className }: LogoMarkProps): JSX.Element {
  return (
    <img
      src={logoUrl}
      alt=""
      className={className}
      style={{ height: size, width: size * LOGO_ASPECT, display: 'block', objectFit: 'contain' }}
      aria-hidden="true"
    />
  )
}

interface LogoWordmarkProps {
  size?: number
  className?: string
  /** Logo above the wordmark instead of beside it — used on the vault-picker/startup
   *  screen, where there's no shortage of vertical space for a proper lockup. */
  stacked?: boolean
}

export function LogoWordmark({ size = 24, className, stacked = false }: LogoWordmarkProps): JSX.Element {
  return (
    <div
      className={className}
      style={
        stacked
          ? { display: 'inline-flex', flexDirection: 'column', alignItems: 'center', gap: size * 0.35 }
          : { display: 'inline-flex', alignItems: 'center', gap: size * 0.4 }
      }
    >
      <LogoMark size={size * (stacked ? 2.4 : 1.35)} />
      <span
        style={{
          fontFamily: 'var(--font-sans)',
          fontWeight: 600,
          fontSize: size,
          letterSpacing: '-0.01em',
          color: 'var(--text)'
        }}
      >
        Caspian
      </span>
    </div>
  )
}
