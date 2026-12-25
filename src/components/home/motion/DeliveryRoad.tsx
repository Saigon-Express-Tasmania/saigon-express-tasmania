/**
 * A dashed road from the right edge of its section to the button marked
 * `data-road-end`, and the van that drives along it. `road.ts` lays the road
 * and moves the van; until then nothing shows. Decoration only.
 */
export default function DeliveryRoad() {
  return (
    <svg className="hm-road" data-road aria-hidden>
      <defs>
        <mask
          id="hm-road-driven"
          maskUnits="userSpaceOnUse"
          x="0"
          y="0"
          width="100%"
          height="100%"
        >
          <path className="hm-road-driven" data-road-path pathLength={1} />
        </mask>
        <linearGradient id="hm-van-beam" x1="1" x2="0">
          <stop offset="0" stopColor="#ffe9a6" stopOpacity=".6" />
          <stop offset="1" stopColor="#ffe9a6" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path className="hm-road-dashes" data-road-path />
      <path
        className="hm-road-dashes hm-road-gold"
        data-road-path
        mask="url(#hm-road-driven)"
      />
      {/* Drawn facing left, its wheels touching the road at 0,0 */}
      <g data-road-van>
        <ellipse cy="1" rx="46" ry="3" fill="#021a1d" opacity=".5" />
        <g className="hm-van-body">
          <path d="M-44-19-128-34V2L-44-11Z" fill="url(#hm-van-beam)" />
          <path
            d="M46-9V-43Q46-49 40-49H-12Q-19-49-23-43L-33-29-42-26Q-46-24-46-19V-9Q-46-6-43-6H43Q46-6 46-9Z"
            fill="#c8102e"
          />
          <path d="M-46-17H46V-12H-46Z" fill="#f5a623" />
          <path d="M-10-44H-13Q-16-44-18-41L-27-28H-10Z" fill="#d6f1f3" />
          <path d="M-4-45V-8" stroke="#8f0a20" strokeWidth="1.2" />
          <path d="M-46-22H-41V-18H-46Z" fill="#fff3c4" />
          <text x="21" y="-34" className="hm-van-name">
            SAIGON
          </text>
          <text x="21" y="-24" className="hm-van-name">
            EXPRESS
          </text>
        </g>
        {[-26, 27].map((x) => (
          <g key={x} transform={`translate(${x} -8)`}>
            <circle r="8.5" fill="#1d1412" />
            <g data-road-wheel>
              <circle r="4.6" fill="#fff9f0" />
              <path d="M-4.6 0H4.6M0-4.6V4.6" stroke="#1d1412" strokeWidth="1.6" />
            </g>
          </g>
        ))}
      </g>
    </svg>
  );
}
