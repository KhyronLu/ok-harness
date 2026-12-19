import React from 'react'

// Three agents harnessed into one ring, with a check for the finished task.
// Keep in step with design/icon.svg.
const arcs = [
  ['M706.0 528.0A214 214 0 0 1 543.8 735.6', 'okh-a1'],
  ['M418.8 729.1A214 214 0 0 1 279.2 505.6', 'okh-a2'],
  ['M328.1 390.4A214 214 0 0 1 585.8 335.6', 'okh-a3'],
]
export function BrandMark({ size = 24, className = '' }) {
  return (
    <svg
      className={'brand-mark ' + className}
      width={size}
      height={size}
      viewBox="230 280 560 520"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="okh-a1" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FF8A5C" />
          <stop offset="1" stopColor="#FF5A3C" />
        </linearGradient>
        <linearGradient id="okh-a2" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FFD25E" />
          <stop offset="1" stopColor="#FFB13B" />
        </linearGradient>
        <linearGradient id="okh-a3" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#4BE3A6" />
          <stop offset="1" stopColor="#2BC4D9" />
        </linearGradient>
      </defs>
      <g fill="none" strokeLinecap="round" strokeWidth="84">
        {arcs.map(([d, id]) => (
          <path key={id} d={d} stroke={'url(#' + id + ')'} />
        ))}
        <path d="M404 540 L486 622 L748 330" stroke="currentColor" strokeLinejoin="round" />
      </g>
    </svg>
  )
}
