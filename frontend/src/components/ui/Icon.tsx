import type { SVGProps } from 'react'

/**
 * Minimal stroke icon set (24×24 grid, 1.75 stroke) used across the shell.
 * Kept in-house to avoid an icon dependency at this stage.
 */
const paths = {
  dashboard: 'M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z',
  registry: 'M4 5h16M4 12h16M4 19h16M8 5v14',
  graph: 'M6 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M18 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M12 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M7.5 7.5l3.5 8.5M16.5 7.5L13 16M8 6h8',
  commitment: 'M12 3l7 4v5c0 4.5-3 8-7 9c-4-1-7-4.5-7-9V7zM9 12l2 2l4-4',
  escrow: 'M4 10h16v10H4zM8 10V7a4 4 0 0 1 8 0v3M12 14v2',
  events: 'M13 2L4 14h7l-1 8l9-12h-7z',
  migration: 'M4 7h12l-3-3M20 17H8l3 3',
  review: 'M9 11l3 3l8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9',
  execution: 'M4 17l6-6l-6-6M12 19h8',
  simulator: 'M12 9v4M12 17h.01M10.3 3.9L2.4 17.5A2 2 0 0 0 4.1 20.5h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6L6 18',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  wallet: 'M3 7a2 2 0 0 1 2-2h13v4M3 7v10a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2M16 14h.01',
} as const

export type IconName = keyof typeof paths

export interface IconProps extends SVGProps<SVGSVGElement> {
  name: IconName
  size?: number
}

export function Icon({ name, size = 18, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      {...props}
    >
      <path d={paths[name]} />
    </svg>
  )
}
