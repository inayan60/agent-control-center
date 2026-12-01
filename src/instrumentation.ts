export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerShutdown } = await import('./server/runtime/runtime');
    registerShutdown();
  }
}
