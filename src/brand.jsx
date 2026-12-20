import React from 'react'

// Three agents harnessed into one ring, a check for the finished task and a
// spark for "done". Keep in step with design/mark.svg (generated with design/icon.svg).
const arcs = [
  ['M725.3 529.5A214 214 0 0 1 542.2 723.9', 'okh-a1'],
  ['M427.7 708.7A214 214 0 0 1 298.1 506.0', 'okh-a2'],
  ['M333.5 393.9A214 214 0 0 1 594.6 314.6', 'okh-a3'],
]
const check =
  'M371.8 562.2L451.5 654.5L516.5 589.5L424.2 509.8ZM518.1 652.8L782.8 332.8L741.2 295.2L449.9 591.2ZM361.0 536.0a37 37 0 1 0 74 0a37 37 0 1 0 -74 0ZM438.0 622.0a46 46 0 1 0 92 0a46 46 0 1 0 -92 0ZM734.0 314.0a28 28 0 1 0 56 0a28 28 0 1 0 -56 0Z'
const star = 'M806 400Q815 443 858 452Q815 461 806 504Q797 461 754 452Q797 443 806 400Z'

export function BrandMark({ size = 24, className = '' }) {
  return (
    <svg
      className={'brand-mark ' + className}
      width={size}
      height={size}
      viewBox="250 250 614 524"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="okh-a1" gradientUnits="userSpaceOnUse" x1="725.3" y1="529.5" x2="542.2" y2="723.9">
          <stop offset="0" stopColor="#FF8A5C" />
          <stop offset="1" stopColor="#FF5A3C" />
        </linearGradient>
        <linearGradient id="okh-a2" gradientUnits="userSpaceOnUse" x1="427.7" y1="708.7" x2="298.1" y2="506.0">
          <stop offset="0" stopColor="#FFB13B" />
          <stop offset="1" stopColor="#FFD25E" />
        </linearGradient>
        <linearGradient id="okh-a3" gradientUnits="userSpaceOnUse" x1="333.5" y1="393.9" x2="594.6" y2="314.6">
          <stop offset="0" stopColor="#4BE3A6" />
          <stop offset="1" stopColor="#2BC4D9" />
        </linearGradient>
      </defs>
      <g fill="none" strokeLinecap="round" strokeWidth="84">
        {arcs.map(([d, id]) => (
          <path key={id} d={d} stroke={'url(#' + id + ')'} />
        ))}
      </g>
      <path d={check} fill="currentColor" />
      <path d={star} fill="#FFD25E" />
      <circle cx="846" cy="372" r="11" fill="currentColor" fillOpacity="0.85" />
    </svg>
  )
}
