const audioExtension = /\.(?:aac|flac|m4a|mp3|oga|ogg|opus|wav)$/i
const youtubeId = /^[A-Za-z0-9_-]{11}$/
const spotifyId = /^[A-Za-z0-9]{22}$/

export const musicFrameOrigins = [
  'https://www.youtube-nocookie.com', 'https://embed.music.apple.com', 'https://open.spotify.com', 'https://w.soundcloud.com',
]

export function createMediaFrame(media) {
  const frame = document.createElement('iframe')
  frame.src = media.frame
  frame.title = `Trình phát ${media.name}`
  if (media.frameHeight) frame.height = String(media.frameHeight)
  frame.referrerPolicy = 'strict-origin-when-cross-origin'
  frame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture'
  return frame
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

export function mountPhoneMusic(form, status, player, source) {
  const hint = status.textContent

  function clear() {
    const audio = player.querySelector('audio')
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    player.replaceChildren()
    player.hidden = source.hidden = true
    source.removeAttribute('href')
    status.textContent = hint
    status.dataset.error = 'false'
  }

  form.addEventListener('submit', event => {
    event.preventDefault()
    clear()
    const media = parseMusicLink(form.querySelector('input').value)
    if (!media) {
      status.textContent = 'Liên kết này chưa phát được. Hãy dán liên kết chia sẻ đầy đủ hoặc đường dẫn HTTPS tới tệp nhạc.'
      status.dataset.error = 'true'
      return
    }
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
    status.textContent = media.note || 'Bấm phát trong trình phát.'
    source.textContent = `Mở tại ${media.name === 'Âm thanh' ? 'nguồn' : media.name}`
    source.href = media.url
    source.hidden = player.hidden = false
    player.append(element)
  })
  return clear
}
