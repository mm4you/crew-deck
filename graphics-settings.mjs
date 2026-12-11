export const qualityLabels = {
  auto: 'Tự động',
  performance: 'Thấp',
  balanced: 'Trung bình',
  high: 'Cao',
}

// Keep the IDs used in existing user profiles.
export const graphicsPresets = {
  performance: { fps: 30, pixelRatio: 1, shadowSize: 0, water: 'static' },
  balanced: { fps: 60, pixelRatio: 1.25, shadowSize: 1024, water: 'waves' },
  high: { fps: 60, pixelRatio: 2, shadowSize: 1536, water: 'reflections' },
}

export const graphicsOptions = {
  graphicsFps: [null, 30, 45, 60],
  graphicsShadows: [null, true, false],
  graphicsReflections: [null, true, false],
  graphicsScale: [null, 50, 75, 100],
}

export function resolveGraphics(settings, hardware) {
  const requested = Object.hasOwn(qualityLabels, settings.qualityPreset) ? settings.qualityPreset : 'auto'
  const lowResources = (hardware.hardwareConcurrency > 0 && hardware.hardwareConcurrency <= 4)
    || (hardware.deviceMemory > 0 && hardware.deviceMemory <= 8)
  const quality = requested === 'auto' ? (lowResources ? 'performance' : 'balanced') : requested
  const preset = graphicsPresets[quality]
  return {
    quality,
    fps: settings.graphicsFps ?? preset.fps,
    pixelRatio: preset.pixelRatio,
    scale: (settings.graphicsScale ?? 100) / 100,
    shadowSize: settings.graphicsShadows === false ? 0 : preset.shadowSize || (settings.graphicsShadows ? 1024 : 0),
    water: settings.graphicsReflections === true ? 'reflections'
      : settings.graphicsReflections === false && preset.water === 'reflections' ? 'waves' : preset.water,
  }
}
