export default async function globalTeardown() {
  await globalThis.__LOCAL_SERVICES__?.stop();
}
