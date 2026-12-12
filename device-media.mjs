const audioExtension = /\.(?:aac|flac|m4a|mp3|oga|ogg|opus|wav)$/i
const youtubeId = /^[A-Za-z0-9_-]{11}$/
const spotifyId = /^[A-Za-z0-9]{22}$/

export const musicFrameOrigins = [
  'https://www.youtube-nocookie.com', 'https://embed.music.apple.com', 'https://open.spotify.com', 'https://w.soundcloud.com',
]

export function createMediaFrame(media) {
  const frame = document.createElement('iframe')
  const src = new URL(media.frame)
  if (media.name === 'YouTube') {
    src.searchParams.set('enablejsapi', '1')
    if (location.protocol === 'http:' || location.protocol === 'https:') src.searchParams.set('origin', location.origin)
  }
  frame.src = src.href
  frame.title = `Trình phát ${media.name}`
  if (media.frameHeight) frame.height = String(media.frameHeight)
  frame.referrerPolicy = 'strict-origin-when-cross-origin'
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture'
  return frame
}

function connectYouTubePlayer(frame, refresh) {
  const origin = new URL(frame.src).origin
  if (origin !== musicFrameOrigins[0]) return null
  const id = `crewdeck-video-${crypto.randomUUID()}`
  let playerState = -1
  let currentTime = 0
  let duration = 0
  let connected = false
  let title = ''
  const send = payload => frame.contentWindow?.postMessage(JSON.stringify({ ...payload, id }), origin)
  const listen = () => send({ event: 'listening' })
  const command = (func, args = []) => send({ event: 'command', func, args })

  function receive(event) {
    if (event.origin !== origin || event.source !== frame.contentWindow || typeof event.data !== 'string') return
    let message
    try { message = JSON.parse(event.data) } catch { return }
    if (message?.id !== id || !['infoDelivery', 'initialDelivery'].includes(message.event)) return
    const info = message.info
    if (!info || typeof info !== 'object') return
    const wasConnected = connected
    const previous = playerState
    connected = true
    if (Number.isFinite(info.playerState)) playerState = info.playerState
    if (Number.isFinite(info.currentTime)) currentTime = info.currentTime
    if (Number.isFinite(info.duration)) duration = info.duration
    if (typeof info.videoData?.title === 'string') title = info.videoData.title
    if (!wasConnected || previous !== playerState || info.duration !== undefined || info.videoData) refresh()
  }

  window.addEventListener('message', receive)
  frame.addEventListener('load', listen)
  listen()
  return {
    get ready() { return connected },
    get playing() { return playerState === 1 },
    get ended() { return playerState === 0 },
    get canSeek() { return duration > 0 && playerState > 0 },
    get title() { return title },
    toggle() { command(playerState === 1 ? 'pauseVideo' : 'playVideo') },
    seek(delta) { command('seekTo', [Math.min(duration, Math.max(0, currentTime + delta)), true]) },
    dispose() {
      window.removeEventListener('message', receive)
      frame.removeEventListener('load', listen)
    },
  }
}

export function parseMusicLink(link) {
  let url
  try { url = new URL(link.trim()) } catch { return null }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null
  const [first, second, third] = url.pathname.split('/').filter(Boolean)
  const host = url.hostname

  if (['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(host)) {
    const id = host === 'youtu.be' ? first : ['shorts', 'live', 'embed'].includes(first) ? second : url.searchParams.get('v')
    if (!id || !youtubeId.test(id)) return null
    return { name: 'YouTube', frame: `https://www.youtube-nocookie.com/embed/${id}`, url: `https://www.youtube.com/watch?v=${id}`, frameHeight: 214 }
  }
  if (host === 'music.apple.com' || host === 'embed.music.apple.com') {
    if (!/^[a-z]{2}$/.test(first) || !['album', 'song', 'playlist', 'music-video', 'station'].includes(second) || !third) return null
    return { name: 'Apple Music', frame: `https://embed.music.apple.com${url.pathname}${url.search}`,
      url: `https://music.apple.com${url.pathname}${url.search}`, frameHeight: second === 'song' || url.searchParams.has('i') ? 175 : 340,
      note: 'Có thể cần đăng nhập để nghe trọn bài.' }
  }
  if (host === 'open.spotify.com') {
    const [kind, id] = first?.startsWith('intl-') || first === 'embed' ? [second, third] : [first, second]
    if (!['track', 'album', 'playlist', 'episode', 'show'].includes(kind) || !spotifyId.test(id)) return null
    return { name: 'Spotify', frame: `https://open.spotify.com/embed/${kind}/${id}`, url: `https://open.spotify.com/${kind}/${id}`, frameHeight: kind === 'track' ? 232 : 352,
      note: 'Có thể cần đăng nhập để nghe trọn bài.' }
  }
  if (host === 'soundcloud.com' || host === 'www.soundcloud.com' || host === 'on.soundcloud.com') {
    if (!first || (host !== 'on.soundcloud.com' && !second)) return null
    const source = `https://${host}${url.pathname}`
    const frame = new URL('https://w.soundcloud.com/player/')
    frame.searchParams.set('url', source)
    frame.searchParams.set('visual', 'false')
    return { name: 'SoundCloud', frame: frame.href, url: source, frameHeight: second === 'sets' ? 300 : 166 }
  }
  if (audioExtension.test(url.pathname)) return { name: 'Âm thanh', audio: url.href, url: url.href }
  return null
}

export function createMediaQueue({ kind, label, isExpanded, expand, frameHost, sceneFrameHost, compactVideoHost, openItem, clearItem, changed }) {
  const card = document.getElementById('media-mini-template').content.firstElementChild.cloneNode(true)
  card.dataset.kind = kind
  const frameSlot = card.querySelector('.media-mini-frame')
  const transport = card.querySelector('.media-mini-actions')
  const title = card.querySelector('[data-media-title]')
  const status = card.querySelector('[data-media-state]')
  const actions = Object.fromEntries([...card.querySelectorAll('[data-media]')].map(button => [button.dataset.media, button]))
  transport.id = `media-controls-${kind}`
  actions.details.setAttribute('aria-controls', transport.id)
  document.getElementById('media-dock').append(card)

  let entries = []
  let position = -1
  let media = null
  let embeddedControls = null

  function setDetails(open) {
    card.dataset.expanded = String(open)
    transport.hidden = !open
    actions.details.setAttribute('aria-expanded', String(open))
    actions.details.title = open ? 'Thu gọn điều khiển phát' : 'Mở điều khiển phát'
  }

  function refresh() {
    const entry = entries[position]
    const nativeMedia = media instanceof HTMLMediaElement ? media : null
    const embedded = media instanceof HTMLIFrameElement
    const playing = nativeMedia ? !nativeMedia.paused && !nativeMedia.ended : embeddedControls?.playing
    const visible = Boolean(entry) && !isExpanded()
    card.hidden = !visible
    card.dataset.playing = String(Boolean(playing))
    if (!visible && !transport.hidden) setDetails(false)
    const sceneHost = visible && embedded ? sceneFrameHost?.() : null
    const videoHost = nativeMedia ? compactVideoHost?.() : null
    frameSlot.hidden = !visible || Boolean(sceneHost) || (!embedded && !videoHost)

    if (embedded) {
      const host = visible ? sceneHost || frameSlot : frameHost
      if (media.parentNode !== host) {
        if (host.moveBefore) host.moveBefore(media, null)
        else host.append(media)
      }
    }
    if (videoHost) {
      const host = visible ? frameSlot : videoHost
      if (media.parentNode !== host) host.append(media)
    }
    if (!entry) return

    const ended = nativeMedia?.ended || embeddedControls?.ended
    const state = playing ? 'Đang phát' : ended ? 'Đã phát xong' : embedded && !embeddedControls?.ready ? 'Trình phát' : 'Tạm dừng'
    const queue = entries.length > 1 ? ` · ${position + 1}/${entries.length}` : ''
    const stateLabel = `${label()} · ${state}${queue}`
    if (status.textContent !== stateLabel) status.textContent = stateLabel
    const titleText = embeddedControls?.title || entry.title
    if (title.textContent !== titleText) title.textContent = title.title = titleText
    actions.prev.disabled = position <= 0
    actions.next.disabled = position >= entries.length - 1
    const hasTransport = !embedded || embeddedControls?.ready
    actions.toggle.hidden = actions.back.hidden = actions.forward.hidden = !hasTransport
    actions.toggle.disabled = nativeMedia ? !nativeMedia.getAttribute('src') : !embeddedControls?.ready
    const ranges = nativeMedia?.seekable
    actions.back.disabled = actions.forward.disabled = nativeMedia
      ? !ranges?.length || ranges.end(ranges.length - 1) <= ranges.start(0)
      : !embeddedControls?.canSeek
    const toggleLabel = playing ? 'Tạm dừng' : 'Phát'
    actions.toggle.title = toggleLabel
    actions.toggle.setAttribute('aria-label', toggleLabel)
    actions.toggle.querySelector('[data-play-shape]').toggleAttribute('hidden', playing)
    actions.toggle.querySelector('[data-pause-shape]').toggleAttribute('hidden', !playing)
  }

  function select(index, autoplay) {
    if (!entries[index]) return
    embeddedControls?.dispose()
    embeddedControls = null
    clearItem(media)
    position = index
    media = openItem(entries[index], autoplay)
    if (media instanceof HTMLMediaElement) {
      for (const type of ['play', 'playing', 'pause', 'durationchange', 'loadedmetadata', 'progress', 'ended', 'emptied']) {
        media.removeEventListener(type, refresh)
        media.addEventListener(type, refresh)
      }
      media.onended = () => select(position + 1, true)
    } else if (media instanceof HTMLIFrameElement) {
      embeddedControls = connectYouTubePlayer(media, refresh)
    }
    refresh()
    changed(entries.length, position)
  }

  function add(items, append = false) {
    if (append && position >= 0) {
      entries.push(...items)
      refresh()
      changed(entries.length, position)
      return
    }
    entries = items
    select(0, false)
  }

  function stop() {
    embeddedControls?.dispose()
    embeddedControls = null
    clearItem(media)
    media = null
    entries = []
    position = -1
    refresh()
    changed(0, -1)
  }

  function seek(delta) {
    if (embeddedControls?.canSeek) return embeddedControls.seek(delta)
    if (!(media instanceof HTMLMediaElement) || !media.seekable.length) return
    const { seekable } = media
    media.currentTime = Math.max(seekable.start(0), Math.min(media.currentTime + delta, seekable.end(seekable.length - 1)))
  }

  actions.details.addEventListener('click', () => setDetails(transport.hidden))
  actions.open.addEventListener('click', expand)
  actions.stop.addEventListener('click', stop)
  actions.prev.addEventListener('click', () => select(position - 1, true))
  actions.next.addEventListener('click', () => select(position + 1, true))
  actions.back.addEventListener('click', () => seek(-10))
  actions.forward.addEventListener('click', () => seek(10))
  actions.toggle.addEventListener('click', () => {
    if (embeddedControls?.ready) return embeddedControls.toggle()
    if (media.paused) void media.play().catch(refresh)
    else media.pause()
  })

  return { add, stop, refresh, focus: () => actions.details.focus(), get current() { return media }, get active() { return position >= 0 } }
}

export function mountPhoneMusic({ form, status, player, source, label, isExpanded, expand, onChange }) {
  const hint = status.textContent

  function clear(media) {
    if (media instanceof HTMLMediaElement) {
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
    media?.remove()
    player.replaceChildren()
    player.hidden = source.hidden = true
    source.removeAttribute('href')
  }

  function openItem(media, autoplay) {
    const element = media.audio ? document.createElement('audio') : createMediaFrame(media)
    if (media.audio) {
      element.controls = true
      element.preload = 'metadata'
      element.src = media.audio
      element.addEventListener('error', () => {
        if (!element.isConnected) return
        status.textContent = 'Không tải được âm thanh. Kiểm tra liên kết hoặc mở tại nguồn.'
        status.dataset.error = 'true'
      })
    }
    source.textContent = `Mở tại ${media.name === 'Âm thanh' ? 'nguồn' : media.name}`
    source.href = media.url
    source.hidden = player.hidden = false
    player.append(element)
    if (autoplay && media.audio) void element.play().catch(() => {})
    return element
  }

  const playback = createMediaQueue({
    kind: 'music', label, isExpanded, expand, frameHost: player,
    openItem, clearItem: clear,
    changed(count, position) {
      status.textContent = count > 1 ? `${position + 1}/${count} mục trong hàng đợi.`
        : count ? 'Bấm phát trong trình phát.' : hint
      status.dataset.error = 'false'
      onChange?.()
    },
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    const media = parseMusicLink(form.querySelector('input').value)
    if (!media) {
      status.textContent = 'Liên kết này chưa phát được. Hãy dán liên kết chia sẻ đầy đủ hoặc đường dẫn HTTPS tới tệp nhạc.'
      status.dataset.error = 'true'
      return
    }
    media.title = media.audio ? new URL(media.url).pathname.split('/').pop() : media.name
    const queued = event.submitter?.value === 'queue' && playback.active
    playback.add([media], queued)
    if (!queued && media.note) status.textContent = media.note
  })
  for (const button of form.querySelectorAll('button[type="submit"]')) button.disabled = false
  return playback
}
