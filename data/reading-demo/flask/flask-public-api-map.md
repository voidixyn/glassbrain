# Flask Public API Map and Request Trace

**Snapshot:** `pallets/flask` at commit `d086db8`  
**Source:** `src/flask/` in this workspace (`flask-d086db8/src/flask/`)  
**Upstream reference:** <https://github.com/pallets/flask/tree/d086db8/src/flask>

This document does two things:

1. Maps the public (and intentionally exposed semi-public) API of `src/flask` module by module.
2. Traces one HTTP request from WSGI entry through context setup, routing, dispatch, response finalization, and teardown, including the imports and function calls involved.

The snapshot uses the Flask 3.2-era design where the request context has been merged into `AppContext`. `RequestContext` and `request_ctx` remain only as deprecated aliases.

---

## 1. Architecture at a glance

Flask is split into a thin WSGI/front-end layer and a sans-IO core:

| Layer | Modules | Responsibility |
| --- | --- | --- |
| Top-level facade | `flask/__init__.py` | Re-exports the supported public names and the `flask.json` module. |
| WSGI application | `flask/app.py` | `Flask`, WSGI entry, request dispatch, exception handling, response finalization, async bridging. |
| Sans-IO app core | `flask/sansio/app.py`, `flask/sansio/scaffold.py` | App configuration, registration structures, URL rules, template registration, error lookup, redirects, URL defaults. No Flask globals or IO. |
| Sans-IO blueprints | `flask/sansio/blueprints.py` | Blueprint registration, deferred setup, nested blueprints. |
| Flask-aware blueprints | `flask/blueprints.py` | Adds `cli`, static-file serving, and resource opening to blueprints. |
| Context and globals | `flask/ctx.py`, `flask/globals.py` | `AppContext`, `g`, context-local proxies, context push/pop and teardown. |
| HTTP wrappers | `flask/wrappers.py` | `Request` and `Response` subclasses with Flask config integration. |
| Helpers | `flask/helpers.py` | `url_for`, `make_response`, `abort`, `redirect`, flashing, file sending, streaming context. |
| Sessions | `flask/sessions.py` | Session interface, signed-cookie sessions, null sessions. |
| Templates | `flask/templating.py` | Jinja environment, dispatching loader, render helpers, template signals. |
| JSON | `flask/json/` | Provider abstraction, default provider, tagged session JSON. |
| Signals | `flask/signals.py` | Blinker signal definitions. |
| Class-based views | `flask/views.py` | `View`, `MethodView`. |
| CLI | `flask/cli.py` | `flask` command group, app discovery, dev server, shell, routes. |
| Testing | `flask/testing.py` | Test client, environ builder, CLI runner. |
| Logging | `flask/logging.py` | App logger creation and WSGI error stream. |
| Debug helpers | `flask/debughelpers.py` | Debug-only error messages and template-loading explanations. |
| Typing | `flask/typing.py` | Public type aliases for callbacks and return values. |
| Entry point | `flask/__main__.py` | Runs the CLI with `python -m flask`. |

The `sansio/README.md` states the design rule for that package:

> "This folder contains code that can be used by alternative Flask implementations, for example Quart. The code therefore cannot do any IO, nor be part of a likely IO path. Finally this code cannot use the Flask globals."

---

## 2. Top-level public API (`flask/__init__.py`)

`flask/__init__.py` is only a re-export facade. The public names and their defining modules are:

| Public name | Kind | Defined in |
| --- | --- | --- |
| `json` | module | `flask/json/__init__.py` |
| `Flask` | class | `flask/app.py` |
| `Blueprint` | class | `flask/blueprints.py` |
| `Config` | class | `flask/config.py` |
| `Request` | class | `flask/wrappers.py` |
| `Response` | class | `flask/wrappers.py` |
| `after_this_request` | function | `flask/ctx.py` |
| `copy_current_request_context` | function | `flask/ctx.py` |
| `has_app_context` | function | `flask/ctx.py` |
| `has_request_context` | function | `flask/ctx.py` |
| `current_app` | `LocalProxy` | `flask/globals.py` |
| `g` | `LocalProxy` | `flask/globals.py` |
| `request` | `LocalProxy` | `flask/globals.py` |
| `session` | `LocalProxy` | `flask/globals.py` |
| `abort` | function | `flask/helpers.py` |
| `flash` | function | `flask/helpers.py` |
| `get_flashed_messages` | function | `flask/helpers.py` |
| `get_template_attribute` | function | `flask/helpers.py` |
| `make_response` | function | `flask/helpers.py` |
| `redirect` | function | `flask/helpers.py` |
| `send_file` | function | `flask/helpers.py` |
| `send_from_directory` | function | `flask/helpers.py` |
| `stream_with_context` | function | `flask/helpers.py` |
| `url_for` | function | `flask/helpers.py` |
| `jsonify` | function | `flask/json/__init__.py` |
| `appcontext_popped` | signal | `flask/signals.py` |
| `appcontext_pushed` | signal | `flask/signals.py` |
| `appcontext_tearing_down` | signal | `flask/signals.py` |
| `before_render_template` | signal | `flask/signals.py` |
| `got_request_exception` | signal | `flask/signals.py` |
| `message_flashed` | signal | `flask/signals.py` |
| `request_finished` | signal | `flask/signals.py` |
| `request_started` | signal | `flask/signals.py` |
| `request_tearing_down` | signal | `flask/signals.py` |
| `template_rendered` | signal | `flask/signals.py` |
| `render_template` | function | `flask/templating.py` |
| `render_template_string` | function | `flask/templating.py` |
| `stream_template` | function | `flask/templating.py` |
| `stream_template_string` | function | `flask/templating.py` |

Not re-exported at the top level, but still public modules/objects: `flask.cli`, `flask.testing`, `flask.sessions`, `flask.views`, `flask.logging`, `flask.config.ConfigAttribute`, `flask.json.provider`, and `flask.json.tag`.

---

## 3. Module-by-module API

### 3.1 `flask/app.py` — `Flask`

`Flask` subclasses `flask.sansio.app.App` and adds the WSGI request/response machinery.

**Class attributes**

| Name | Purpose |
| --- | --- |
| `default_config` | Default configuration mapping (debug, secret key, cookie settings, max content/form limits, template options, automatic `OPTIONS`). |
| `request_class` | Request class, default `flask.wrappers.Request`. |
| `response_class` | Response class, default `flask.wrappers.Response`. |
| `session_interface` | Session backend, default `SecureCookieSessionInterface()`. |

**Constructor and setup**

| Name | Location | Purpose |
| --- | --- | --- |
| `Flask.__init__` | `app.py:308` | Calls `App.__init__`, creates `app.cli`, and registers the static-file route if `static_folder` is set. |
| `Flask.get_send_file_max_age` | `app.py:363` | Reads `SEND_FILE_MAX_AGE_DEFAULT` and converts `timedelta` to seconds. |
| `Flask.send_static_file` | `app.py:390` | View used by the automatic static route. Delegates to `send_from_directory`. |
| `Flask.open_resource` | `app.py:412` | Opens a read-only file relative to `root_path`. |
| `Flask.open_instance_resource` | `app.py:445` | Opens a file relative to `instance_path`, including for writing. |
| `Flask.create_jinja_environment` | `app.py:467` | Builds the Jinja `Environment`, installs `url_for`, `get_flashed_messages`, `config`, and proxies, and sets the JSON dumps policy. |
| `Flask.create_url_adapter` | `app.py:507` | Binds a Werkzeug `MapAdapter` to a request environ or to `SERVER_NAME`. |
| `Flask.make_shell_context` | `app.py:618` | Runs shell context processors and returns the interactive shell namespace. |
| `Flask.run` | `app.py:630` | Runs the Werkzeug development server. |
| `Flask.test_client` | `app.py:755` | Creates a `FlaskClient`. |
| `Flask.test_cli_runner` | `app.py:813` | Creates a `FlaskCliRunner`. |

**Dispatch and error pipeline**

| Name | Location | Purpose |
| --- | --- | --- |
| `handle_http_exception` | `app.py:830` | Finds an error handler for an `HTTPException`, or returns the exception. |
| `handle_user_exception` | `app.py:865` | Handles exceptions from the request pipeline; routes `HTTPException` to `handle_http_exception` unless trapped. |
| `handle_exception` | `app.py:897` | Last-resort handler: sends `got_request_exception`, re-raises when propagating, or logs and returns a 500 response. |
| `log_exception` | `app.py:950` | Logs the current exception through `app.logger`. |
| `dispatch_request` | `app.py:966` | Raises routing errors, handles automatic `OPTIONS`, or calls the matched view. |
| `full_dispatch_request` | `app.py:992` | Sends `request_started`, runs preprocessors, dispatches, catches exceptions, finalizes. |
| `finalize_request` | `app.py:1021` | Converts the return value with `make_response`, runs `process_response`, sends `request_finished`. |
| `make_default_options_response` | `app.py:1053` | Builds the automatic `OPTIONS` response. |
| `preprocess_request` | `app.py:1366` | Runs URL value preprocessors and `before_request` functions for app and blueprints. |
| `process_response` | `app.py:1394` | Runs per-request and registered `after_request` functions, then saves the session. |
| `do_teardown_request` | `app.py:1420` | Runs `teardown_request` functions and sends `request_tearing_down`. |
| `do_teardown_appcontext` | `app.py:1453` | Runs `teardown_appcontext` functions and sends `appcontext_tearing_down`. |

**Response and sync helpers**

| Name | Location | Purpose |
| --- | --- | --- |
| `ensure_sync` | `app.py:1065` | Returns sync functions unchanged and wraps coroutine functions with `async_to_sync`. |
| `async_to_sync` | `app.py:1079` | Uses `asgiref.sync.async_to_sync`; raises if the `async` extra is not installed. |
| `url_for` | `app.py:1102` | Builds URLs through the active adapter, applies defaults, handles blueprint-relative endpoints, and calls build-error handlers. |
| `make_response` | `app.py:1224` | Converts strings, bytes, iterators, dicts, lists, tuples, responses, and WSGI callables into a `Response`. |
| `update_template_context` | `app.py:588` | Adds context processors for blueprints then the app, preserving explicit template arguments. |
| `raise_routing_exception` | `app.py:560` | Internal routing hook; in debug mode may replace redirects with `FormDataRoutingRedirect`. |

**Context factories and WSGI entry**

| Name | Location | Purpose |
| --- | --- | --- |
| `app_context` | `app.py:1481` | Creates an `AppContext` with no request data. |
| `request_context` | `app.py:1501` | Creates an `AppContext` from a WSGI environ. |
| `test_request_context` | `app.py:1517` | Builds an environ with `testing.EnvironBuilder` and creates a request context. |
| `wsgi_app` | `app.py:1566` | The real WSGI implementation: creates a context, pushes it, dispatches, handles exceptions, calls the response, and pops the context. |
| `__call__` | `app.py:1618` | Delegates to `wsgi_app`, allowing middleware to wrap `app.wsgi_app`. |

**Notable internal behavior**

- `Flask.__init_subclass__` (`app.py:252`) detects subclasses that override dispatch/error/teardown methods with the old signature. It emits a deprecation warning and wraps the method with `remove_ctx`/`add_ctx` so old and new signatures can coexist until Flask 4.0.
- `should_ignore_error` (`sansio/app.py:929`) is deprecated in this snapshot; its use in `full_dispatch_request` and `wsgi_app` emits a warning.

---

### 3.2 `flask/sansio/app.py` — `App`

`App` is the sans-IO application core inherited by `Flask`. It knows about registration and configuration but does not implement WSGI or use Flask context globals.

**Class attributes**

`aborter_class`, `jinja_environment`, `app_ctx_globals_class`, `config_class`, `testing`, `secret_key`, `permanent_session_lifetime`, `json_provider_class`, `jinja_options`, `url_rule_class`, `url_map_class`, `test_client_class`, `test_cli_runner_class`, `default_config`, `response_class`.

**Construction and discovery**

| Name | Location | Purpose |
| --- | --- | --- |
| `App.__init__` | `sansio/app.py:280` | Calls `Scaffold.__init__`, finds the instance path, creates `config`, `aborter`, `json`, registration lists, blueprint registry, extensions dict, and `url_map`. |
| `App.name` | `sansio/app.py:423` | Cached application name, derived from `import_name` or the main module filename. |
| `App.logger` | `sansio/app.py:440` | Cached logger from `flask.logging.create_logger`. |
| `App.jinja_env` | `sansio/app.py:467` | Cached Jinja environment, created by `create_jinja_environment`. |
| `App.make_config` | `sansio/app.py:480` | Creates the `Config` object with defaults and `DEBUG` from the environment. |
| `App.make_aborter` | `sansio/app.py:496` | Instantiates `aborter_class`. |
| `App.auto_find_instance_path` | `sansio/app.py:508` | Calculates the instance directory with `find_package`. |
| `App.create_global_jinja_loader` | `sansio/app.py:521` | Creates a `DispatchingJinjaLoader`. |
| `App.select_jinja_autoescape` | `sansio/app.py:534` | Enables autoescaping for HTML/XML/SVG-like extensions. |
| `App.debug` | `sansio/app.py:550` | Property backed by `config["DEBUG"]`; setter also updates Jinja auto-reload. |

**Registration**

| Name | Location | Purpose |
| --- | --- | --- |
| `register_blueprint` | `sansio/app.py:570` | Calls `blueprint.register(self, options)`. |
| `iter_blueprints` | `sansio/app.py:598` | Iterates registered blueprints in registration order. |
| `add_url_rule` | `sansio/app.py:605` | Normalizes methods, creates a `url_rule_class`, adds it to `url_map`, and records the view function. |
| `template_filter` / `add_template_filter` | `sansio/app.py:670`, `699` | Register Jinja filters. |
| `template_test` / `add_template_test` | `sansio/app.py:720`, `756` | Register Jinja tests. |
| `template_global` / `add_template_global` | `sansio/app.py:779`, `810` | Register Jinja globals. |
| `teardown_appcontext` | `sansio/app.py:827` | Registers an app-context teardown function. |
| `shell_context_processor` | `sansio/app.py:858` | Registers a shell context processor. |

**Error handling, URL building, redirects**

| Name | Location | Purpose |
| --- | --- | --- |
| `_find_error_handler` | `sansio/app.py:869` | Internal lookup by blueprint, code, exception class, and MRO. |
| `trap_http_exception` | `sansio/app.py:894` | Decides whether an HTTP exception should bypass handlers. |
| `redirect` | `sansio/app.py:940` | Creates a redirect response using the app response class. |
| `inject_url_defaults` | `sansio/app.py:961` | Applies URL default callbacks for the endpoint and blueprint chain. |
| `handle_url_build_error` | `sansio/app.py:982` | Runs URL build-error handlers or re-raises `BuildError`. |

---

### 3.3 `flask/sansio/scaffold.py` — `Scaffold`

`Scaffold` is the shared registration surface for `App` and `Blueprint`. It holds the data structures populated by the decorators.

**Module-level helpers**

| Name | Location | Exposed? | Purpose |
| --- | --- | --- | --- |
| `setupmethod` | `sansio/scaffold.py:42` | semi-public | Wraps setup methods so they call `_check_setup_finished` first. |
| `find_package` | `sansio/scaffold.py:762` | semi-public | Returns `(prefix, package_path)` for an import name. |
| `_endpoint_from_view_func` | `sansio/scaffold.py:709` | private | Uses the view function's `__name__` as endpoint. |
| `_find_package_path` | `sansio/scaffold.py:717` | private | Resolves package/module filesystem path. |

**Instance attributes**

`view_functions`, `error_handler_spec`, `before_request_funcs`, `after_request_funcs`, `teardown_request_funcs`, `template_context_processors`, `url_value_preprocessors`, `url_default_functions`, `static_folder`, `static_url_path`, `template_folder`, `root_path`, `import_name`.

The registration dictionaries use the shape `{scope: ...}` where `scope` is `None` for the app or a blueprint name.

**Properties**

| Name | Location | Purpose |
| --- | --- | --- |
| `static_folder` | `sansio/scaffold.py:223` | Absolute static folder path, or `None`. |
| `has_static_folder` | `sansio/scaffold.py:240` | Whether a static folder is configured. |
| `static_url_path` | `sansio/scaffold.py:248` | Configured or derived static URL prefix. |
| `jinja_loader` | `sansio/scaffold.py:271` | `FileSystemLoader` for `template_folder`, or `None`. |

**Route registration decorators**

`get`, `query`, `post`, `put`, `delete`, `patch`, `route`, `add_url_rule`, `endpoint`.

**Request hook registration**

`before_request`, `after_request`, `teardown_request`, `context_processor`, `url_value_preprocessor`, `url_defaults`.

**Error handler registration**

`errorhandler`, `register_error_handler`, and static helper `_get_exc_class_and_code`.

---

### 3.4 `flask/sansio/blueprints.py` — `Blueprint` core and `BlueprintSetupState`

**`BlueprintSetupState`** (`sansio/blueprints.py:34`)

Temporary state object passed to deferred blueprint setup callbacks.

Attributes: `app`, `blueprint`, `options`, `first_registration`, `subdomain`, `url_prefix`, `name`, `name_prefix`, `url_defaults`.

Method: `add_url_rule` (`sansio/blueprints.py:87`) prefixes the rule with `url_prefix`, prefixes the endpoint with the blueprint name chain, merges URL defaults, and calls `app.add_url_rule`.

**`Blueprint`** (`sansio/blueprints.py:119`)

Core blueprint behavior:

| Name | Location | Purpose |
| --- | --- | --- |
| `__init__` | `sansio/blueprints.py:174` | Validates name, stores `url_prefix`, `subdomain`, deferred functions, URL defaults, CLI group, and nested blueprints. |
| `record` | `sansio/blueprints.py:223` | Registers a deferred setup function. |
| `record_once` | `sansio/blueprints.py:232` | Registers a deferred function that only runs on first registration. |
| `make_setup_state` | `sansio/blueprints.py:246` | Creates a `BlueprintSetupState`. |
| `register_blueprint` | `sansio/blueprints.py:255` | Records a nested blueprint. |
| `register` | `sansio/blueprints.py:273` | Registers all deferred functions, merges callbacks into the app, registers nested blueprints, and adds CLI commands. |
| `add_url_rule` | `sansio/blueprints.py:412` | Records a deferred URL rule. |
| `_merge_blueprint_funcs` | `sansio/blueprints.py:379` | Copies blueprint-scoped handlers into app dictionaries under the dotted blueprint name. |

Additional setup decorators:

- App-wide template registration: `app_template_filter`, `add_app_template_filter`, `app_template_test`, `add_app_template_test`, `app_template_global`, `add_app_template_global`.
- App-wide request hooks: `before_app_request`, `after_app_request`, `teardown_app_request`, `app_context_processor`, `app_errorhandler`, `app_url_value_preprocessor`, `app_url_defaults`.

The blueprint also inherits all `Scaffold` decorators (`route`, `get`, `post`, `before_request`, `errorhandler`, etc.), which register blueprint-scoped behavior.

---

### 3.5 `flask/blueprints.py` — Flask-aware `Blueprint`

This module re-exports `BlueprintSetupState` and defines the public `Blueprint` subclass used at the top level.

| Name | Location | Purpose |
| --- | --- | --- |
| `Blueprint.__init__` | `blueprints.py:19` | Calls the sans-IO blueprint constructor and creates `self.cli = AppGroup()`. |
| `Blueprint.get_send_file_max_age` | `blueprints.py:55` | Reads `current_app.config["SEND_FILE_MAX_AGE_DEFAULT"]`. |
| `Blueprint.send_static_file` | `blueprints.py:82` | Serves files from the blueprint's static folder. |
| `Blueprint.open_resource` | `blueprints.py:104` | Opens a read-only resource relative to the blueprint root. |

The sans-IO `Blueprint` is not normally instantiated directly; `flask.Blueprint` is the public class.

---

### 3.6 `flask/ctx.py` — contexts and context helpers

**`_AppCtxGlobals`** (`ctx.py:30`)

The object behind `g`. It is a plain namespace with dictionary-like helpers:

`__getattr__`, `__setattr__`, `__delattr__`, `get`, `pop`, `setdefault`, `__contains__`, `__iter__`, `__repr__`.

**Context helper functions**

| Name | Location | Purpose |
| --- | --- | --- |
| `after_this_request` | `ctx.py:118` | Appends a callback to the current context's per-request after-request list. |
| `copy_current_request_context` | `ctx.py:154` | Wraps a function so it runs in a copy of the current `AppContext`. |
| `has_request_context` | `ctx.py:209` | True when a context is active and carries request data. |
| `has_app_context` | `ctx.py:235` | True when any app context is active. |

**`AppContext`** (`ctx.py:260`)

In this snapshot `AppContext` represents both app-only and request-bearing contexts.

| Name | Location | Purpose |
| --- | --- | --- |
| `__init__` | `ctx.py:300` | Stores app, creates `g`, creates the URL adapter, stores request/session, initializes flashes and per-request after-request functions. |
| `from_environ` | `ctx.py:339` | Creates a request from the environ, attaches the app JSON module, and builds the context. |
| `has_request` | `ctx.py:350` | Whether this context was created with a request. |
| `copy` | `ctx.py:355` | Creates a new context sharing the same request and session objects. |
| `request` | `ctx.py:370` | Returns the request or raises if this is app-only. |
| `_get_session` | `ctx.py:381` | Lazily opens the session through `app.session_interface`, falling back to a null session. |
| `session` | `ctx.py:395` | Returns the lazily opened session and sets `session.accessed = True`. |
| `match_request` | `ctx.py:405` | Runs `url_adapter.match(return_rule=True)` and stores the rule/args or routing exception. |
| `push` | `ctx.py:416` | Sets `_cv_app`, sends `appcontext_pushed`, opens the session, and matches the request. Handles nested pushes. |
| `pop` | `ctx.py:446` | Runs request teardown, closes the request, runs app teardown, resets the context var, sends `appcontext_popped`, and aggregates teardown errors. |
| `__enter__` / `__exit__` | `ctx.py:506`, `510` | `with` block support. |
| `__repr__` | `ctx.py:518` | Describes the context and, when present, the request method and URL. |

**Deprecated alias**

`ctx.__getattr__` (`ctx.py:528`) returns `AppContext` for the name `RequestContext` with a `DeprecationWarning`.

---

### 3.7 `flask/globals.py` — context-local proxies

The context variable is `_cv_app` (`globals.py:40`), a `ContextVar[AppContext]`.

| Public name | Location | Resolves to |
| --- | --- | --- |
| `app_ctx` | `globals.py:41` | The active `AppContext`. |
| `current_app` | `globals.py:44` | `app_ctx.app`. |
| `g` | `globals.py:47` | `app_ctx.g`. |
| `request` | `globals.py:57` | `app_ctx.request` (request contexts only). |
| `session` | `globals.py:60` | `app_ctx.session` (request contexts only). |

`globals.__getattr__` (`globals.py:65`) provides the deprecated `request_ctx` name, returning `app_ctx` with a warning.

Type-checking-only proxy classes (`FlaskProxy`, `AppContextProxy`, `_AppCtxGlobalsProxy`, `RequestProxy`, `SessionMixinProxy`) make the `LocalProxy` objects look like their concrete types to type checkers.

---

### 3.8 `flask/helpers.py` — request/response helpers

**Public functions**

| Name | Location | Purpose |
| --- | --- | --- |
| `get_debug_flag` | `helpers.py:28` | Reads `FLASK_DEBUG`. |
| `get_load_dotenv` | `helpers.py:36` | Reads `FLASK_SKIP_DOTENV`. |
| `stream_with_context` | `helpers.py:63` | Keeps the request context available while a streaming generator is consumed. |
| `make_response` | `helpers.py:151` | Creates a response via `current_app.make_response`. |
| `url_for` | `helpers.py:200` | Delegates to `current_app.url_for`. |
| `redirect` | `helpers.py:254` | Uses `current_app.redirect` when in an app context, otherwise Werkzeug's redirect. |
| `abort` | `helpers.py:281` | Uses `current_app.aborter` when in an app context, otherwise Werkzeug's abort. |
| `get_template_attribute` | `helpers.py:304` | Loads a macro or variable exported by a template. |
| `flash` | `helpers.py:326` | Appends a message to the session and sends `message_flashed`. |
| `get_flashed_messages` | `helpers.py:360` | Reads and caches flashed messages on `app_ctx._flashes`. |
| `send_file` | `helpers.py:417` | Wraps `werkzeug.utils.send_file` with Flask config and request environ. |
| `send_from_directory` | `helpers.py:543` | Wraps `werkzeug.utils.send_from_directory`. |

**Semi-public / internal helpers**

- `get_root_path` (`helpers.py:587`) is marked `:meta private:` but is used by `Scaffold`.
- `_prepare_send_file_kwargs` (`helpers.py:402`) injects the environ, `USE_X_SENDFILE`, response class, root path, and max-age callback.
- `_split_blueprint_path` (`helpers.py:644`) splits a dotted blueprint name into `[full, parent, ...]` and is cached.
- `_CollectErrors` (`helpers.py:654`) collects teardown exceptions and raises them as a `BaseExceptionGroup`.

---

### 3.9 `flask/wrappers.py` — `Request` and `Response`

**`Request`** (`wrappers.py:18`)

Extends `werkzeug.wrappers.Request`.

| Name | Location | Purpose |
| --- | --- | --- |
| `json_module` | `wrappers.py:31` | Defaults to `flask.json`; replaced with `app.json` in `AppContext.from_environ`. |
| `url_rule` | `wrappers.py:43` | Matched Werkzeug `Rule` or `None`. |
| `view_args` | `wrappers.py:47` | Matched view arguments or `None`. |
| `routing_exception` | `wrappers.py:53` | Routing error, if matching failed. |
| `max_content_length` | `wrappers.py:60` | Per-request override or `MAX_CONTENT_LENGTH` config. |
| `max_form_memory_size` | `wrappers.py:93` | Per-request override or `MAX_FORM_MEMORY_SIZE` config. |
| `max_form_parts` | `wrappers.py:120` | Per-request override or `MAX_FORM_PARTS` config. |
| `endpoint` | `wrappers.py:147` | `url_rule.endpoint`, if matched. |
| `blueprint` | `wrappers.py:162` | Blueprint portion of the endpoint. |
| `blueprints` | `wrappers.py:181` | Blueprint name chain via `_split_blueprint_path`. |
| `_load_form_data` | `wrappers.py:197` | Adds debug-only multipart/enctype diagnostics. |
| `on_json_loading_failed` | `wrappers.py:212` | In non-debug mode, replaces detailed JSON errors with a generic `BadRequest`. |

**`Response`** (`wrappers.py:222`)

Extends `werkzeug.wrappers.Response`.

- `default_mimetype = "text/html"`.
- `json_module = flask.json`.
- `autocorrect_location_header = False`.
- `max_cookie_size` property reads `MAX_COOKIE_SIZE` from the app or falls back to Werkzeug's default.

---

### 3.10 `flask/config.py` — `Config` and `ConfigAttribute`

**`ConfigAttribute`** (`config.py:20`)

Descriptor that forwards reads and writes to `obj.config[name]`, with an optional converter. Used by `App.testing`, `App.secret_key`, and `App.permanent_session_lifetime`.

**`Config`** (`config.py:50`)

A `dict` subclass with loading helpers:

| Name | Location | Purpose |
| --- | --- | --- |
| `from_envvar` | `config.py:102` | Loads a file named by an environment variable. |
| `from_prefixed_env` | `config.py:126` | Loads `PREFIX_*` environment variables, JSON-decoding values and supporting `__` nesting. |
| `from_pyfile` | `config.py:187` | Executes a Python config file relative to `root_path`. |
| `from_object` | `config.py:218` | Copies uppercase attributes from an object or import string. |
| `from_file` | `config.py:256` | Loads a file with a caller-provided loader (JSON, TOML, etc.). |
| `from_mapping` | `config.py:304` | Updates from a mapping/kwargs, keeping uppercase keys. |
| `get_namespace` | `config.py:323` | Extracts and optionally lowercases/trims keys sharing a prefix. |

---

### 3.11 `flask/sessions.py` — session backends

| Name | Location | Purpose |
| --- | --- | --- |
| `SessionMixin` | `sessions.py:24` | Adds `permanent`, `new`, `modified`, and `accessed` to a mapping. |
| `SecureCookieSession` | `sessions.py:57` | `CallbackDict` subclass tracking mutation. |
| `NullSession` | `sessions.py:83` | Read-only empty session that raises a helpful error on mutation. |
| `SessionInterface` | `sessions.py:100` | Base interface: `make_null_session`, `is_null_session`, cookie config getters, `get_expiration_time`, `should_set_cookie`, `open_session`, `save_session`. |
| `session_json_serializer` | `sessions.py:273` | Shared `TaggedJSONSerializer`. |
| `SecureCookieSessionInterface` | `sessions.py:284` | Default signed-cookie backend. |

`SecureCookieSessionInterface` details:

- `get_signing_serializer` builds a `URLSafeTimedSerializer` from `SECRET_KEY` and `SECRET_KEY_FALLBACKS`.
- `open_session` reads the session cookie, verifies the signature, and returns a `SecureCookieSession` or `None`.
- `save_session` adds `Vary: Cookie` when accessed, deletes empty modified sessions, and sets the cookie with configured domain/path/security options.

---

### 3.12 `flask/json/__init__.py` — JSON facade

Functions in this module delegate to `current_app.json` when an app context exists, otherwise to Python's `json` module.

| Name | Location | Purpose |
| --- | --- | --- |
| `dumps` | `json/__init__.py:13` | Serialize to a JSON string. |
| `dump` | `json/__init__.py:47` | Serialize to a file. |
| `loads` | `json/__init__.py:77` | Deserialize a string/bytes. |
| `load` | `json/__init__.py:108` | Deserialize from a file. |
| `jsonify` | `json/__init__.py:138` | Creates a JSON `Response` through `current_app.json.response`. |

---

### 3.13 `flask/json/provider.py` — JSON providers

**`JSONProvider`** (`json/provider.py:19`)

Base class with a weak reference to the app.

- `dumps`, `loads`: required overrides.
- `dump`, `load`: default file wrappers around `dumps`/`loads`.
- `response`: serializes arguments and returns `app.response_class` with JSON mimetype.
- `_prepare_response_obj`: normalizes positional/keyword arguments.

**`DefaultJSONProvider`** (`json/provider.py:124`)

Uses the standard library `json` module.

| Attribute / method | Purpose |
| --- | --- |
| `default` | `_default` converter for dates, decimals, UUIDs, dataclasses, and `__html__` objects. |
| `ensure_ascii`, `sort_keys` | Serialization defaults. |
| `compact`, `mimetype` | Pretty-print and content-type behavior. |
| `dumps`, `loads` | Standard library JSON calls. |
| `response` | Adds indentation in debug mode or when `compact=False`; otherwise uses compact separators. |

`_default` (`json/provider.py:108`) is the shared fallback converter used without an app context.

---

### 3.14 `flask/json/tag.py` — tagged JSON for sessions

| Name | Location | Purpose |
| --- | --- | --- |
| `JSONTag` | `json/tag.py:60` | Base class for a type tag: `check`, `to_json`, `to_python`, `tag`. |
| `TagDict` | `json/tag.py:93` | Handles one-item dicts whose key looks like a registered tag. |
| `PassDict` | `json/tag.py:119` | Recursively tags normal dicts. |
| `TagTuple` | `json/tag.py:133` | Encodes tuples. |
| `PassList` | `json/tag.py:147` | Recursively tags lists. |
| `TagBytes` | `json/tag.py:159` | Base64-encodes bytes. |
| `TagMarkup` | `json/tag.py:173` | Serializes `__html__` objects and restores `Markup`. |
| `TagUUID` | `json/tag.py:191` | Encodes UUIDs as hex. |
| `TagDateTime` | `json/tag.py:205` | Encodes datetimes with HTTP date formatting. |
| `TaggedJSONSerializer` | `json/tag.py:219` | Registers tags, `tag`/`untag` values, and dumps/loads tagged JSON. |

`TaggedJSONSerializer` is used by `SecureCookieSessionInterface` to preserve non-JSON Python types in signed cookies.

---

### 3.15 `flask/templating.py` — Jinja integration

| Name | Location | Purpose |
| --- | --- | --- |
| `Environment` | `templating.py:36` | Jinja environment that installs the app's global dispatching loader. |
| `DispatchingJinjaLoader` | `templating.py:49` | Searches the app loader first, then blueprint loaders; supports `EXPLAIN_TEMPLATE_LOADING`. |
| `render_template` | `templating.py:136` | Selects a template and renders it with context. |
| `render_template_string` | `templating.py:151` | Renders a template source string. |
| `stream_template` | `templating.py:181` | Renders a named template as a context-preserving stream. |
| `stream_template_string` | `templating.py:200` | Renders a source string as a stream. |

Internals:

- `_default_template_ctx_processor` (`templating.py:21`) injects concrete `g` and, when present, concrete `request` into template contexts.
- `_render` (`templating.py:123`) updates the context, sends `before_render_template`, renders, then sends `template_rendered`.
- `_stream` (`templating.py:163`) wraps a template generator with `stream_with_context` and sends `template_rendered` when generation completes.

---

### 3.16 `flask/signals.py` — Blinker signals

All are signals in a private `Namespace`:

| Name | Signal name |
| --- | --- |
| `template_rendered` | `template-rendered` |
| `before_render_template` | `before-render-template` |
| `request_started` | `request-started` |
| `request_finished` | `request-finished` |
| `request_tearing_down` | `request-tearing-down` |
| `got_request_exception` | `got-request-exception` |
| `appcontext_tearing_down` | `appcontext-tearing-down` |
| `appcontext_pushed` | `appcontext-pushed` |
| `appcontext_popped` | `appcontext-popped` |
| `message_flashed` | `message-flashed` |

Signals are sent with `_async_wrapper=app.ensure_sync`, so async receivers can be used with Flask's async bridge.

---

### 3.17 `flask/views.py` — class-based views

| Name | Location | Purpose |
| --- | --- | --- |
| `http_method_funcs` | `views.py:11` | Method names recognized by `MethodView`. |
| `View` | `views.py:16` | Base class with `methods`, `provide_automatic_options`, `decorators`, `init_every_request`, `dispatch_request`, and `as_view`. |
| `MethodView` | `views.py:138` | Dispatches to a method named after the HTTP verb (lowercase); `HEAD` falls back to `get`. |

`View.as_view` creates a route callable, applies class decorators, copies metadata, and calls `current_app.ensure_sync(self.dispatch_request)`.

---

### 3.18 `flask/cli.py` — command-line interface

**Public classes and functions**

| Name | Location | Purpose |
| --- | --- | --- |
| `NoAppException` | `cli.py:37` | Raised when no Flask app can be located. |
| `find_best_app` | `cli.py:41` | Finds `app`/`application` or a factory in a module. |
| `find_app_by_string` | `cli.py:120` | Resolves a `module:name` app specification. |
| `prepare_import` | `cli.py:200` | Converts a path to an import name. |
| `locate_app` | `cli.py:230` | Imports a module and finds the app. |
| `get_version` | `cli.py:267` | Click callback for `--version`. |
| `version_option` | `cli.py:283` | Click `--version` option object. |
| `ScriptInfo` | `cli.py:293` | Holds app import path, factory, arbitrary data, debug flag, and dotenv preference; `load_app` locates and caches the app. |
| `pass_script_info` | `cli.py:375` | Click pass decorator for `ScriptInfo`. |
| `with_appcontext` | `cli.py:380` | Ensures a callback runs with an app context. |
| `AppGroup` | `cli.py:405` | `click.Group` whose commands are automatically wrapped in `with_appcontext`. |
| `FlaskGroup` | `cli.py:531` | Main Flask CLI group; loads plugin commands, app commands, default `run`/`shell`/`routes` commands, and app discovery options. |
| `load_dotenv` | `cli.py:698` | Loads `.env`/`.flaskenv` via python-dotenv. |
| `show_server_banner` | `cli.py:766` | Prints the development-server banner. |
| `CertParamType` | `cli.py:780` | Click type for certificates / `adhoc` SSL contexts. |
| `SeparatedPathType` | `cli.py:867` | Click type for OS-path-separated path lists. |
| `run_command` | `cli.py:934` | `flask run` command. |
| `shell_command` | `cli.py:1000` | `flask shell` command. |
| `routes_command` | `cli.py:1060` | `flask routes` command. |
| `cli` | `cli.py:1109` | Main `FlaskGroup` instance named `flask`. |
| `main` | `cli.py:1121` | Calls `cli.main()`. |

Private CLI helpers include `_called_with_wrong_args`, `_set_app`, `_set_debug`, `_env_file_callback`, `_validate_key`, `_path_is_ancestor`, `_app_option`, `_debug_option`, and `_env_file_option`.

---

### 3.19 `flask/testing.py` — test utilities

| Name | Location | Purpose |
| --- | --- | --- |
| `EnvironBuilder` | `testing.py:27` | Werkzeug environ builder configured from the Flask app (`SERVER_NAME`, `APPLICATION_ROOT`, `PREFERRED_URL_SCHEME`); uses `app.json.dumps`. |
| `FlaskClient` | `testing.py:109` | Werkzeug test client with Flask context preservation, JSON module wiring, and `session_transaction`. |
| `FlaskCliRunner` | `testing.py:265` | Click runner that defaults to the app CLI and supplies a `ScriptInfo`. |

`FlaskClient` adds:

- `session_transaction` context manager.
- `open`, which copies the environ, invokes the client, and re-pushes preserved contexts.
- `__enter__`/`__exit__` to preserve request contexts until the block exits.

---

### 3.20 `flask/logging.py` — logging integration

| Name | Location | Purpose |
| --- | --- | --- |
| `wsgi_errors_stream` | `logging.py:16` | `LocalProxy` returning `request.environ["wsgi.errors"]` or `sys.stderr`. |
| `has_level_handler` | `logging.py:31` | Checks the logger chain for a handler that covers the effective level. |
| `default_handler` | `logging.py:52` | Default `StreamHandler` using `wsgi_errors_stream`. |
| `create_logger` | `logging.py:58` | Gets/creates the app logger, sets debug level, and adds the default handler if needed. |

---

### 3.21 `flask/debughelpers.py` — debug-only helpers

| Name | Location | Purpose |
| --- | --- | --- |
| `UnexpectedUnicodeError` | `debughelpers.py:17` | Explains Unicode issues in form data. |
| `DebugFilesKeyError` | `debughelpers.py:23` | Explains file field key errors. |
| `FormDataRoutingRedirect` | `debughelpers.py:50` | Explains redirects that would discard a request body. |
| `attach_enctype_error_multidict` | `debughelpers.py:81` | Adds a debug-friendly files multidict. |
| `explain_template_loading_attempts` | `debughelpers.py:124` | Prints template loader attempts for `EXPLAIN_TEMPLATE_LOADING`. |

These are imported lazily inside the request path so debug-only machinery is not loaded in normal operation.

---

### 3.22 `flask/typing.py` — callback/return type aliases

| Alias | Meaning |
| --- | --- |
| `ResponseValue` | Response, string, bytes, list, mapping, iterators, async iterables. |
| `HeaderValue` | String or sequence of strings for one header. |
| `HeadersValue` | `Headers`, mapping of headers, or sequence of header pairs. |
| `ResponseReturnValue` | `ResponseValue` plus response/status/headers tuples and WSGI applications. |
| `ResponseClass` | Type variable bound to Werkzeug `Response`. |
| `AppOrBlueprintKey` | `str` or `None`; `None` means app scope. |
| `AfterRequestCallable` | Sync or async after-request callback. |
| `BeforeRequestCallable` | Sync or async before-request callback. |
| `ShellContextProcessorCallable` | Shell namespace callback. |
| `TeardownCallable` | Sync or async teardown callback. |
| `TemplateContextProcessorCallable` | Sync or async template context callback. |
| `TemplateFilterCallable`, `TemplateGlobalCallable`, `TemplateTestCallable` | Jinja callbacks. |
| `URLDefaultCallable` | URL defaults callback. |
| `URLValuePreprocessorCallable` | URL value preprocessor callback. |
| `ErrorHandlerCallable` | Sync or async error handler. |
| `RouteCallable` | Sync or async view callable. |

`BeforeFirstRequestCallable` is also defined but is not used by the current app implementation.

---

### 3.23 `flask/__main__.py` — module entry point

```python
from .cli import main

main()
```

Running `python -m flask` therefore enters `flask.cli.main`.

---

## 4. Import graph

### 4.1 Internal import edges

The important internal edges for the request path are:

```text
flask/__init__.py
├── flask.app
│   ├── flask.cli
│   ├── flask.typing
│   ├── flask.ctx (AppContext)
│   ├── flask.globals (_cv_app, app_ctx, g, request, session)
│   ├── flask.helpers
│   │   └── flask.globals
│   │   └── flask.signals
│   ├── flask.sansio.app
│   │   ├── flask.sansio.scaffold
│   │   │   ├── flask.helpers (get_root_path)
│   │   │   └── flask.templating (_default_template_ctx_processor)
│   │   ├── flask.config
│   │   ├── flask.ctx (_AppCtxGlobals)
│   │   ├── flask.helpers
│   │   ├── flask.json.provider
│   │   ├── flask.logging
│   │   └── flask.templating
│   ├── flask.sessions
│   ├── flask.signals
│   ├── flask.templating
│   └── flask.wrappers
├── flask.blueprints
│   ├── flask.cli
│   ├── flask.globals
│   ├── flask.helpers
│   └── flask.sansio.blueprints
│       └── flask.sansio.scaffold
├── flask.config
├── flask.ctx
├── flask.globals
├── flask.helpers
├── flask.json
│   └── flask.globals
├── flask.signals
├── flask.templating
│   ├── flask.ctx
│   ├── flask.globals
│   ├── flask.helpers
│   └── flask.signals
└── flask.wrappers
    ├── flask.globals
    ├── flask.helpers
    └── flask.json
```

There is no runtime import cycle through the request path: `ctx` and `templating` import `helpers`, while `helpers` imports only `globals` and `signals`; `globals` does not import the application/context modules at runtime.

### 4.2 Third-party dependencies by module

| Dependency | Used by |
| --- | --- |
| `werkzeug` | Routing, HTTP wrappers, exceptions, request/response, file serving, test client, local proxies, redirects. |
| `jinja2` | Templating environment and loaders. |
| `click` | CLI groups, commands, options, testing runner. |
| `blinker` | Signal namespace and signals. |
| `itsdangerous` | Signed session cookies. |
| `markupsafe` | `Markup` handling in tagged JSON. |
| `asgiref` | Optional async view bridge in `Flask.async_to_sync`. |
| `python-dotenv` | Optional environment loading in the CLI. |

---

## 5. Request trace: from WSGI call to teardown

### 5.1 High-level sequence

```text
WSGI server
  -> Flask.__call__
     -> Flask.wsgi_app
        -> Flask.request_context
           -> AppContext.from_environ
              -> app.request_class(environ)
              -> AppContext.__init__
                 -> app.app_ctx_globals_class()
                 -> app.create_url_adapter(request)
                    -> url_map.bind_to_environ
        -> ctx.push
           -> _cv_app.set(ctx)
           -> appcontext_pushed.send
           -> ctx._get_session
              -> session_interface.open_session
              -> session_interface.make_null_session (if needed)
           -> ctx.match_request
              -> url_adapter.match(return_rule=True)
                 -> request.url_rule / request.view_args
                 or request.routing_exception
        -> Flask.full_dispatch_request
           -> request_started.send
           -> Flask.preprocess_request
              -> url_value_preprocessors
              -> before_request_funcs
           -> Flask.dispatch_request
              -> raise_routing_exception (if matching failed)
              -> make_default_options_response (automatic OPTIONS)
              -> view_functions[rule.endpoint](**view_args)
           -> Flask.handle_user_exception (on exception)
              -> handle_http_exception
                 -> _find_error_handler
              -> registered handler
           -> Flask.finalize_request
              -> Flask.make_response
                 -> app.json.response (for dict/list)
              -> Flask.process_response
                 -> ctx._after_request_functions
                 -> after_request_funcs
                 -> session_interface.save_session
              -> request_finished.send
        -> Response.__call__(environ, start_response)
        -> Flask.handle_exception (on uncaught exception)
           -> got_request_exception.send
           -> log_exception
           -> InternalServerError
           -> _find_error_handler
           -> finalize_request(from_error_handler=True)
        -> ctx.pop
           -> do_teardown_request
              -> teardown_request_funcs
              -> request_tearing_down.send
           -> request.close
           -> do_teardown_appcontext
              -> teardown_appcontext_funcs
              -> appcontext_tearing_down.send
           -> _cv_app.reset
           -> appcontext_popped.send
```

### 5.2 Step-by-step trace with source locations

#### Step 1: WSGI entry

`Flask.__call__` (`app.py:1618`) immediately calls `Flask.wsgi_app` (`app.py:1566`). The indirection exists so middleware can replace `app.wsgi_app` without losing the `Flask` object.

#### Step 2: Build a request-bearing `AppContext`

`wsgi_app` calls `self.request_context(environ)` (`app.py:1592`), which is:

```python
def request_context(self, environ):
    return AppContext.from_environ(self, environ)
```

`AppContext.from_environ` (`ctx.py:339`):

1. Creates `app.request_class(environ)`.
2. Sets `request.json_module = app.json`.
3. Calls `AppContext(app, request=request)`.

`AppContext.__init__` (`ctx.py:300`) then:

- stores `app`;
- creates `g = app.app_ctx_globals_class()`;
- calls `app.create_url_adapter(request)`;
- stores `_request` and an initially `None` `_session`;
- prepares `_flashes` and `_after_request_functions`;
- records the URL adapter, or stores an `HTTPException` on `request.routing_exception` if binding fails.

`Flask.create_url_adapter` (`app.py:507`) applies `TRUSTED_HOSTS`, computes the host with `werkzeug.wsgi.get_host`, handles `host_matching`/`subdomain_matching`, and calls `self.url_map.bind_to_environ(...)`.

#### Step 3: Push the context

`ctx.push()` (`ctx.py:416`):

1. Increments `_push_count`; nested pushes return early once already active.
2. Sets `_cv_app.set(self)`. From this point the `current_app`, `g`, `request`, and `session` `LocalProxy` objects in `globals.py` resolve to this context.
3. Sends `appcontext_pushed` with `app.ensure_sync`.
4. If the context has a request:
   - Calls `_get_session()` (`ctx.py:381`). If no session is cached, it calls `app.session_interface.open_session(app, request)` and falls back to `make_null_session`.
   - If `url_adapter` is not `None`, calls `match_request()` (`ctx.py:405`).
5. `match_request` calls `url_adapter.match(return_rule=True)`. On success it stores `request.url_rule` and `request.view_args`; on an `HTTPException` it stores the exception in `request.routing_exception`.

The ordering is deliberate: the session is opened before URL matching so custom URL converters that touch `session` work.

#### Step 4: Enter full dispatch

`wsgi_app` calls `self.full_dispatch_request(ctx)` (`app.py:1597`). `full_dispatch_request` (`app.py:992`):

1. Emits the deprecated `should_ignore_error` warning if a subclass defines it.
2. Sets `_got_first_request = True`.
3. Sends `request_started`.
4. Calls `preprocess_request(ctx)`.
5. If preprocessing returns `None`, calls `dispatch_request(ctx)`.
6. Catches `Exception` and routes it to `handle_user_exception(ctx, e)`.
7. Passes the result to `finalize_request(ctx, rv)`.

#### Step 5: Preprocessors and `before_request`

`preprocess_request` (`app.py:1366`):

- Computes `names = (None, *reversed(req.blueprints))`, so the app runs first, then parent blueprints, then the current blueprint.
- Calls `url_value_preprocessors` for each scope.
- Calls `before_request_funcs` for each scope via `ensure_sync`.
- If any `before_request` function returns non-`None`, that value becomes the response value and dispatch is skipped.

`req.blueprints` comes from `Request.blueprints` (`wrappers.py:181`), which uses `_split_blueprint_path` on the endpoint's blueprint prefix.

#### Step 6: Dispatch

`dispatch_request` (`app.py:966`):

1. Takes `req = ctx.request`.
2. If `req.routing_exception` is set, calls `raise_routing_exception(req)` (`app.py:560`).
3. Gets `rule = req.url_rule`.
4. If the rule provides automatic `OPTIONS` and the request method is `OPTIONS`, returns `make_default_options_response(ctx)` (`app.py:1053`), which uses `ctx.url_adapter.allowed_methods()`.
5. Otherwise calls:

```python
self.ensure_sync(self.view_functions[rule.endpoint])(**req.view_args)
```

This is where a normal function view, a `View.as_view` callable, or a `MethodView` dispatch is invoked. For `MethodView`, `dispatch_request` calls `current_app.ensure_sync(getattr(self, request.method.lower()))`.

#### Step 7: Error handling during dispatch

If preprocessing or dispatch raises, `handle_user_exception` (`app.py:865`) runs:

- `BadRequestKeyError` is marked for detailed display when in debug mode or when `TRAP_BAD_REQUEST_ERRORS` is set.
- If the exception is an `HTTPException` and `trap_http_exception(e)` is false, it calls `handle_http_exception(ctx, e)`.
- `handle_http_exception` (`app.py:830`) returns the exception unchanged when it has no code or is a `RoutingException`; otherwise it looks up a handler with `_find_error_handler(e, ctx.request.blueprints)` and calls it through `ensure_sync`.
- For non-HTTP exceptions, `handle_user_exception` also looks up a handler; if none exists it re-raises.

`_find_error_handler` (`sansio/app.py:869`) searches in this order:

1. Blueprint-specific handler by status code.
2. App-wide handler by status code.
3. Blueprint-specific handler by exception class/MRO.
4. App-wide handler by exception class/MRO.

If `handle_user_exception` re-raises, the exception escapes `full_dispatch_request` and is caught by `wsgi_app`, which calls `handle_exception`.

`handle_exception` (`app.py:897`):

1. Saves `sys.exc_info()`.
2. Sends `got_request_exception`.
3. If `PROPAGATE_EXCEPTIONS` is true (or `None` and `testing`/`debug` is true), re-raises.
4. Otherwise logs the exception, builds `InternalServerError(original_exception=e)`, runs a 500 handler if registered, and calls `finalize_request(ctx, server_error, from_error_handler=True)`.

#### Step 8: Convert the return value to a response

`finalize_request` (`app.py:1021`) calls `make_response(rv)` (`app.py:1224`).

`make_response` handles:

- tuples `(body, status, headers)`, `(body, status)`, `(body, headers)`;
- `None` (error);
- `str`, `bytes`, `bytearray`, iterators (wrapped in `response_class`);
- `dict`/`list` via `self.json.response(rv)`;
- other Werkzeug responses or WSGI callables via `response_class.force_type`;
- status and header overrides.

For dict/list returns, execution enters `DefaultJSONProvider.response` (`json/provider.py:189`), which calls `dumps` and returns `self._app.response_class(...)`.

#### Step 9: Process the response

`process_response` (`app.py:1394`):

1. Runs `ctx._after_request_functions` (registered with `after_this_request`).
2. Iterates `chain(ctx.request.blueprints, (None,))`, so the current blueprint runs first, then parents, then the app; within each scope, registered functions run in reverse registration order.
3. Calls each function through `ensure_sync`.
4. If the session is not a null session, calls `self.session_interface.save_session(self, ctx._get_session(), response)`.

`SecureCookieSessionInterface.save_session` (`sessions.py:337`):

- adds `Vary: Cookie` if the session was accessed;
- deletes the cookie if the session became empty and was modified;
- otherwise sets the signed cookie when `should_set_cookie` is true;
- adds `Vary: Cookie` again when a cookie is set/deleted.

Then `request_finished` is sent with the response. If `from_error_handler=True`, exceptions in this finalization are logged and suppressed rather than re-raised.

#### Step 10: Return the WSGI response

`wsgi_app` calls `response(environ, start_response)`. The default `Response` inherits Werkzeug's WSGI `__call__`, which writes headers and returns the response body iterable.

If the body is a streaming generator, the iterable may be consumed after `wsgi_app` returns. That is why `stream_with_context` (`helpers.py:63`) exists: it captures the current context and re-pushes it while the generator is consumed.

#### Step 11: Pop and tear down

Regardless of success or failure, `wsgi_app` executes its `finally` block and calls `ctx.pop(error)` (`ctx.py:446`).

Before popping, `wsgi_app` may:

- call the Werkzeug debugger's `werkzeug.debug.preserve_context` hook;
- pass `None` instead of the error if the deprecated `should_ignore_error` returns true.

`AppContext.pop`:

1. Verifies the context is pushed and is the active context.
2. Decrements `_push_count`; if nested pushes remain, returns without cleanup.
3. If the context has a request, calls `app.do_teardown_request(self, exc)` (`app.py:1420`):
   - runs `teardown_request_funcs` for the current blueprint, parents, then the app, in reverse registration order within each scope;
   - sends `request_tearing_down`.
4. Calls `self._request.close()`.
5. Calls `app.do_teardown_appcontext(self, exc)` (`app.py:1453`):
   - runs `teardown_appcontext_funcs` in reverse order;
   - sends `appcontext_tearing_down`.
6. Resets `_cv_app` to its previous value, making `current_app`, `g`, `request`, and `session` unavailable again.
7. Sends `appcontext_popped`.
8. Raises a `BaseExceptionGroup` if any teardown callback failed.

Both teardown methods use `_CollectErrors` (`helpers.py:654`) so all callbacks run even if one fails.

---

## 6. Request-path alternatives

### 6.1 Routing failure

If `url_adapter.match` raises during `push`, the exception is stored on `request.routing_exception` rather than propagated immediately. Dispatch later calls `raise_routing_exception`, which either:

- raises the stored exception, or
- in debug mode, replaces a body-discarding redirect with `FormDataRoutingRedirect` (`debughelpers.py:50`).

The raised exception then flows through `handle_user_exception` -> `handle_http_exception` or `handle_exception`.

### 6.2 `abort` and HTTP exceptions

`flask.abort` (`helpers.py:281`) calls `current_app.aborter(code, ...)` when a context exists. Werkzeug's `Aborter` raises an `HTTPException`, which is caught by `full_dispatch_request` and passed to `handle_user_exception`.

`handle_http_exception` skips handlers for exceptions without a code and for `RoutingException`, so internal routing control flow is not exposed to user error handlers.

### 6.3 Blueprint request scopes

For an endpoint like `parent.child.view`:

- `request.endpoint` is the full endpoint.
- `request.blueprint` is `parent.child`.
- `request.blueprints` is `["parent.child", "parent"]`.
- `preprocess_request` runs app, then `parent`, then `parent.child`.
- `process_response` runs `parent.child`, then `parent`, then app.
- Teardown follows the same child-to-parent-to-app order.

Blueprint-scoped callbacks live in the shared `Scaffold` dictionaries under dotted names; `Blueprint._merge_blueprint_funcs` (`sansio/blueprints.py:379`) copies them into the app's dictionaries at registration time.

### 6.4 Streaming responses

`render_template` builds a string. `stream_template` (`templating.py:181`), `stream_template_string`, and user generators return iterators. `make_response` wraps iterators in the response class, and `stream_with_context` preserves `request`/`session`/`g` while the WSGI server consumes the body after the context has otherwise been popped.

### 6.5 Debug mode

Debug mode affects several points in the trace:

- `create_url_adapter` and `Request` diagnostics;
- `raise_routing_exception` and `FormDataRoutingRedirect`;
- `handle_exception` propagation (`PROPAGATE_EXCEPTIONS` defaults to testing/debug);
- `DefaultJSONProvider.response` pretty-printing;
- template auto-reload and `EXPLAIN_TEMPLATE_LOADING`;
- `Request._load_form_data` and `on_json_loading_failed` diagnostics.

---

## 7. Public API summary by category

### Application and registration

`Flask`, `Blueprint`, `Config`, `ConfigAttribute`, `App` (sans-IO), `Scaffold`, `BlueprintSetupState`, `View`, `MethodView`.

### Context and globals

`AppContext`, `_AppCtxGlobals` (the `g` object type), `current_app`, `g`, `request`, `session`, `app_ctx`, `has_app_context`, `has_request_context`, `after_this_request`, `copy_current_request_context`.

### Request/response construction

`Request`, `Response`, `make_response`, `redirect`, `abort`, `send_file`, `send_from_directory`.

### URLs and templates

`url_for`, `render_template`, `render_template_string`, `stream_template`, `stream_template_string`, `get_template_attribute`, `Environment`, `DispatchingJinjaLoader`.

### Sessions and JSON

`SessionInterface`, `SecureCookieSessionInterface`, `SessionMixin`, `SecureCookieSession`, `NullSession`, `session_json_serializer`; `jsonify`, `dumps`, `dump`, `loads`, `load`, `JSONProvider`, `DefaultJSONProvider`, `TaggedJSONSerializer`.

### Signals

`request_started`, `request_finished`, `request_tearing_down`, `got_request_exception`, `appcontext_pushed`, `appcontext_popped`, `appcontext_tearing_down`, `before_render_template`, `template_rendered`, `message_flashed`.

### CLI and testing

`FlaskGroup`, `AppGroup`, `ScriptInfo`, `with_appcontext`, `FlaskClient`, `FlaskCliRunner`, `EnvironBuilder`, `run_command`, `shell_command`, `routes_command`, `cli`, `main`.

---

## 8. Public/private boundary notes

- Names beginning with `_` are internal. This includes `_cv_app`, `_AppCtxGlobals`, `_CollectErrors`, `_split_blueprint_path`, `_prepare_send_file_kwargs`, `_find_error_handler`, and `_default_template_ctx_processor`.
- `flask/sansio/` is intentionally usable by alternative implementations, but it is not re-exported from `flask/__init__.py`. Treat `App`, `Scaffold`, and the sans-IO `Blueprint` as a stable extension layer rather than the primary public facade.
- `RequestContext` (from `flask.ctx`) and `request_ctx` (from `flask.globals`) are deprecated aliases in this snapshot and will be removed in Flask 4.0.
- `should_ignore_error` is deprecated in this snapshot.
- Overriding dispatch/error/teardown methods with the old pre-`AppContext` signature triggers a deprecation wrapper installed by `Flask.__init_subclass__`.
- `flask/debughelpers.py` classes and functions are debug support code, imported lazily from request paths.
- `flask/typing.py` contains typing-only names; they are useful to extension authors but have no runtime behavior beyond alias assignment.
