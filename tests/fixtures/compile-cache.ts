// These fixtures deliberately replace the environment. Forward only the offline
// runner's cache setting to child processes that reload the same server modules.
export function childCompileCache(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (env.OPENTV_TEST_MODE !== '1' || env.NODE_DISABLE_COMPILE_CACHE === '1' || env.NODE_V8_COVERAGE) {
    return {};
  }
  return env.NODE_COMPILE_CACHE ? { NODE_COMPILE_CACHE: env.NODE_COMPILE_CACHE } : {};
}
