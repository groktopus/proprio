#include <node_api.h>
#include <sys/prctl.h>

static napi_value is_nondumpable(napi_env env, napi_callback_info info) {
  (void)info;
  int dumpable = prctl(PR_GET_DUMPABLE, 0L, 0L, 0L, 0L);
  napi_value result;
  if (dumpable < 0 || napi_get_boolean(env, dumpable == 0, &result) != napi_ok) {
    napi_throw_error(env, NULL, "Could not read the GitHub signing controller dump state");
    return NULL;
  }
  return result;
}

NAPI_MODULE_INIT() {
  if (prctl(PR_SET_DUMPABLE, 0L, 0L, 0L, 0L) != 0 ||
      prctl(PR_GET_DUMPABLE, 0L, 0L, 0L, 0L) != 0) {
    napi_throw_error(env, NULL, "Could not mark the GitHub signing controller nondumpable");
    return NULL;
  }
  napi_value probe;
  if (napi_create_function(env, "isNondumpable", NAPI_AUTO_LENGTH,
                           is_nondumpable, NULL, &probe) != napi_ok ||
      napi_set_named_property(env, exports, "isNondumpable", probe) != napi_ok) {
    napi_throw_error(env, NULL, "Could not initialize the GitHub signing dump state probe");
    return NULL;
  }
  return exports;
}
