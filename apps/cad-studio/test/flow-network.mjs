/** Keep the desktop pilot on its Vite origin, with an empty local response for font styles. */
export async function installStudioOriginRoutes(context, studioUrl) {
  const studioOrigin = new URL(studioUrl).origin;
  const counts = { stubbedFonts: 0, blockedRequests: 0 };
  await context.route('**/*', route => {
    const origin = new URL(route.request().url()).origin;
    if (origin === studioOrigin) return route.continue();
    if (origin === 'https://fonts.googleapis.com') {
      counts.stubbedFonts++;
      return route.fulfill({ contentType: 'text/css', body: '' });
    }
    counts.blockedRequests++;
    return route.abort();
  });
  return counts;
}
