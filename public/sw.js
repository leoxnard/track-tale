// Shows the trip page's notifications. It deliberately has no fetch handler:
// the page is always served live, and nothing here can keep a stale copy of it.

self.addEventListener("push", (event) => {
  const news = event.data.json();
  event.waitUntil(
    self.registration.showNotification(news.title, {
      body: news.body,
      icon: news.icon,
      // One per trip: an unread one is replaced rather than stacked upon.
      tag: news.url,
      data: { url: news.url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Always loaded afresh: a tab left open since yesterday does not have the
  // entries this was about.
  event.waitUntil(self.clients.openWindow(event.notification.data.url));
});
