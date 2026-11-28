self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("message", event => {
  const data = self.navigator;
  if (event.source) {
    event.source.postMessage({
      userAgent: data.userAgent,
      platform: data.platform,
      uaDataPlatform: data.userAgentData ? data.userAgentData.platform : null,
      maxTouchPoints: data.maxTouchPoints,
      origin: self.origin
    });
  }
});
