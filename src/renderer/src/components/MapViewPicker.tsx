import { useEffect, useRef, useState } from 'react'
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'

export interface MapView {
  center: { lat: number; lng: number }
  zoom: number
}

interface SearchResult {
  label: string
  lat: number
  lon: number
  boundingbox?: [string, string, string, string]
}

const DEFAULT_VIEW: MapView = { center: { lat: 20, lng: 0 }, zoom: 2 }

interface MapViewPickerProps {
  onChange: (view: MapView) => void
}

/** Embedded in CreateCanvasModal's map step — an interactive OSM map + place search so
 *  the user can pick where the canvas opens by default, instead of always starting at
 *  the whole-world view. Purely a picker: it never touches pins/sidecars itself, just
 *  reports the current view up via `onChange` for the create call to seed the canvas
 *  with. */
export function MapViewPicker({ onChange }: MapViewPickerProps): JSX.Element {
  const mapElRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string>()
  const [results, setResults] = useState<SearchResult[]>([])

  useEffect(() => {
    if (!mapElRef.current) return
    // Default zoom control sits top-left, right under the search bar (which spans the
    // full width up there) — its z-index wins, covering the first few characters typed.
    // Moved to bottom-left instead, clear of both the search bar and the attribution.
    const map = L.map(mapElRef.current, { attributionControl: true, zoomControl: false }).setView(
      [DEFAULT_VIEW.center.lat, DEFAULT_VIEW.center.lng],
      DEFAULT_VIEW.zoom
    )
    L.control.zoom({ position: 'bottomleft' }).addTo(map)
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(map)
    mapRef.current = map

    const report = (): void => {
      const c = map.getCenter()
      onChange({ center: { lat: c.lat, lng: c.lng }, zoom: map.getZoom() })
    }
    map.on('moveend zoomend', report)
    report()

    return () => {
      map.off('moveend zoomend', report)
      map.remove()
      mapRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function search(): Promise<void> {
    const q = query.trim()
    if (!q) return
    setSearching(true)
    setSearchError(undefined)
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=6&q=${encodeURIComponent(q)}`
      )
      if (!res.ok) throw new Error('Search failed.')
      const data = (await res.json()) as {
        display_name: string
        lat: string
        lon: string
        boundingbox?: [string, string, string, string]
      }[]
      setResults(
        data.map((d) => ({ label: d.display_name, lat: parseFloat(d.lat), lon: parseFloat(d.lon), boundingbox: d.boundingbox }))
      )
    } catch {
      setResults([])
      setSearchError('Could not search for that place.')
    } finally {
      setSearching(false)
    }
  }

  function pickResult(r: SearchResult): void {
    const map = mapRef.current
    if (!map) return
    if (r.boundingbox) {
      const [south, north, west, east] = r.boundingbox.map(Number)
      map.fitBounds([
        [south, west],
        [north, east]
      ])
    } else {
      map.setView([r.lat, r.lon], 12)
    }
    setResults([])
    setQuery(r.label)
  }

  return (
    <div>
      <label style={{ display: 'block', fontSize: 12, color: 'var(--text-faint)', marginBottom: 4 }}>
        Starting view
      </label>
      <div style={{ position: 'relative', marginBottom: 12 }}>
        <div style={{ position: 'absolute', top: 8, left: 8, right: 8, zIndex: 500 }}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void search()
              }
            }}
            placeholder="Search for a place to zoom to…"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              color: 'var(--text)',
              fontSize: 13,
              padding: '7px 10px',
              outline: 'none',
              boxShadow: 'var(--shadow-md)'
            }}
          />
          {results.length > 0 && (
            <div
              className="scroll-region"
              style={{
                marginTop: 4,
                maxHeight: 160,
                overflowY: 'auto',
                background: 'var(--bg-surface)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                boxShadow: 'var(--shadow-md)'
              }}
            >
              {results.map((r, i) => (
                <button
                  key={i}
                  onClick={() => pickResult(r)}
                  className="focus-ring"
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '7px 10px',
                    fontSize: 12,
                    color: 'var(--text)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {r.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div ref={mapElRef} style={{ height: 220, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)' }} />
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: -6, marginBottom: 12 }}>
        {searching ? 'Searching…' : searchError ?? 'Pan/zoom or search. This is where the project opens by default.'}
      </div>
    </div>
  )
}
