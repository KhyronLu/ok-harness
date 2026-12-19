self.addEventListener('push', (event) => {
  const data = event.data?.json()
  if (!/^[a-f0-9-]{36}$/.test(data?.room)) return
  event.waitUntil(
    self.registration.showNotification('OK Harness', {
      body: '有一项任务已完成',
      icon: '/phone/icon.png',
      tag: data.room + '-' + data.seq,
      data: { room: data.room },
    }),
  )
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      const room = event.notification.data.room
      const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true })
      const win = windows.find((w) => new URL(w.url).pathname === '/phone/')
      if (win) {
        win.postMessage({ room })
        return win.focus()
      }
      await clients.openWindow('/phone/#room=' + encodeURIComponent(room))
    })(),
  )
})
