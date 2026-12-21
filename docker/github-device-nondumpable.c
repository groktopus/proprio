#include <node_api.h>
#include <sys/prctl.h>

NAPI_MODULE_INIT() {
  if (prctl(PR_SET_DUMPABLE, 0L, 0L, 0L, 0L) != 0 ||
      prctl(PR_GET_DUMPABLE, 0L, 0L, 0L, 0L) != 0) {
    napi_throw_error(env, NULL, "Could not mark the GitHub signing controller nondumpable");
    return NULL;
  }
  return exports;
}
