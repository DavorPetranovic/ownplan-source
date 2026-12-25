/** Only send an agent token to an explicit HTTPS origin or a local development server. */
export function workerHost(value = 'http://localhost:8787'): { host: string } | string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return '--host is not a web address';
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return 'a host on the network needs https';
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    return '--host needs an origin without credentials, a path, query or fragment';
  return { host: url.origin };
}
