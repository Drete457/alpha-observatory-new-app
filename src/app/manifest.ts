import type { MetadataRoute } from 'next'

/**
 * Web app manifest (app/manifest.ts convention → served at /manifest.webmanifest,
 * auto-linked from <head>). Icons are pre-rendered from logo.svg (see public/icons);
 * the SVG entry covers any-resolution support where allowed. The logo art is full-bleed
 * on white, so the "any" render doubles safely as the "maskable" set.
 */
type ManifestIcon = NonNullable<MetadataRoute.Manifest['icons']>[number]

export default function manifest(): MetadataRoute.Manifest {
  const png = (size: number, maskable = false): ManifestIcon => ({
    src: `/icons/icon-${size}${maskable ? '-maskable' : ''}.png`,
    sizes: `${size}x${size}`,
    type: 'image/png',
    ...(maskable ? { purpose: 'maskable' as const } : {}),
  })

  return {
    name: 'Alpha Observatory',
    short_name: 'Alpha Obs.',
    description: 'Alpha Observatory — membership, activities and reception management.',
    id: '/',
    start_url: '/en',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#be2727',
    icons: [
      { src: '/logo.svg', sizes: 'any', type: 'image/svg+xml' },
      png(48),
      png(72),
      png(96),
      png(128),
      png(144),
      png(156),
      png(192),
      png(256),
      png(384),
      png(512),
      png(192, true),
      png(512, true),
    ],
  }
}
