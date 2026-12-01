# Flask Public API Map and HTTP Request Lifecycle

**Source:** `flask-d086db8/src/flask` (Flask commit `d086db8`)

This document maps the public API of Flask by module, explains what each entry
point is for, and then follows a single HTTP request from the WSGI application
entry point through routing, view dispatch, response construction, and context
teardown.

**Convention used here:** Flask has no `__all__` in its package root. This map
treats names re-exported from `flask/__init__.py`, documented classes and
functions, and public (non-underscore) module-level definitions as the API
surface. Some entries are advanced extension points or implementation hooks;
they are marked as such. Underscore-prefixed helpers are internal and appear
only where they are needed to explain the request path.

All references are to files under `src/flask`.

---

## 1. Module Map at a Glance

| Module | Responsibility | Main public entries |
| --- | --- | --- |
| `__init__.py` | The `flask` package facade | `Flask`, `Blueprint`, `Request`, `Response`, context proxies, response/URL helpers, template functions, signals |
| `app.py` | WSGI application implementation and request lifecycle | `Flask` |
| `sansio/app.py` | IO-free application base shared with Quart | `App` |
| `sansio/scaffold.py` | Shared registration behavior for apps and blueprints | `Scaffold`, `setupmethod`, `find_package` |
| `sansio/blueprints.py` | IO-free blueprint implementation | `Blueprint`, `BlueprintSetupState` |
| `blueprints.py` | Flask-specific blueprint additions | `Blueprint`, `BlueprintSetupState` |
| `ctx.py` | Application/request context and context helpers | `AppContext`, `_AppCtxGlobals`, `after_this_request`, `copy_current_request_context`, `has_app_context`, `has_request_context` |
| `globals.py` | Context-local proxies | `app_ctx`, `current_app`, `g`, `request`, `session` |
| `wrappers.py` | Flask request and response subclasses | `Request`, `Response` |
| `helpers.py` | User-facing convenience functions | `url_for`, `make_response`, `redirect`, `abort`, `flash`, `get_flashed_messages`, `send_file`, `send_from_directory`, `stream_with_context`, `get_template_attribute` |
| `templating.py` | Jinja integration | `Environment`, `DispatchingJinjaLoader`, `render_template`, `render_template_string`, `stream_template`, `stream_template_string` |
| `json/` | JSON serialization package | `jsonify`, `dumps`, `dump`, `loads`, `load`; JSON providers and tagged serialization |
| `config.py` | Configuration container | `Config`, `ConfigAttribute` |
| `sessions.py` | Session interfaces and cookie sessions | `SessionInterface`, `SecureCookieSessionInterface`, `SessionMixin`, `SecureCookieSession`, `NullSession` |
| `signals.py` | Blinker signal objects | Ten lifecycle/template/message signals |
| `views.py` | Class-based views | `View`, `MethodView` |
| `cli.py` | Click-based CLI | `FlaskGroup`, `AppGroup`, `ScriptInfo`, `run_command`, `shell_command`, `routes_command`, app discovery functions |
| `testing.py` | Test helpers | `EnvironBuilder`, `FlaskClient`, `FlaskCliRunner` |
| `logging.py` | Application logging | `wsgi_errors_stream`, `has_level_handler`, `default_handler`, `create_logger` |
| `debughelpers.py` | Debug-only diagnostics | Debug exception classes and template-loading diagnostics |
| `typing.py` | Public typing aliases | Route, response, callback, and handler aliases |
| `__main__.py` | `python -m flask` entry | Calls `cli.main` |
| `py.typed` | PEP 561 marker | Declares inline type information |

---

## 2. Package Facade: `flask/__init__.py`

This module re-exports the supported top-level names. Most users import from
`flask` rather than from the implementation modules.

### 2.1 Application, request, and response objects

| Entry point | Role |
| --- | --- |
| `Flask` | The WSGI application class. Central registry for routes, views, config, Jinja environment, error handlers, CLI, and request lifecycle hooks. |
| `Blueprint` | A reusable collection of routes and callbacks that is registered on one or more applications later. |
| `Config` | Dictionary-like configuration object with loaders for Python files, objects, environment variables, and mappings. |
| `Request` | Flask's Werkzeug request subclass. Adds `endpoint`, `blueprint`, `blueprints`, routing state, and Flask config-aware size limits. |
| `Response` | Flask's Werkzeug response subclass. Defaults to `text/html`, Flask JSON support, and config-driven cookie size. |
| `json` | The `flask.json` subpackage, re-exported as an attribute of the package. |

### 2.2 Context and context-local proxies

| Entry point | Role |
| --- | --- |
| `current_app` | Proxy to the active `Flask` application. |
| `g` | Proxy to the per-application-context namespace object. |
| `request` | Proxy to the active request. |
| `session` | Proxy to the active session; accessing it marks the session as accessed. |
| `after_this_request` | Registers a response callback for only the current request. |
| `copy_current_request_context` | Copies the current request context into a background function wrapper. |
| `has_app_context` | Returns whether an application context is active. |
| `has_request_context` | Returns whether an application context with request data is active. |

### 2.3 URL, response, and file helpers

| Entry point | Role |
| --- | --- |
| `url_for` | Builds a URL for an endpoint using the active app/request URL adapter. |
| `make_response` | Converts a view return value into a `Response` object. |
| `redirect` | Creates a redirect response, defaulting to status `303`. |
| `abort` | Raises an HTTP exception for a status code, using the app's aborter when available. |
| `send_file` | Sends a file by path or file-like object with conditional/range support. |
| `send_from_directory` | Safely sends a file beneath a trusted directory. |
| `flash` | Stores a one-shot message in the session for the next request. |
| `get_flashed_messages` | Reads and clears flashed messages for the current request. |
| `stream_with_context` | Keeps the current request context alive while a response generator runs. |
| `get_template_attribute` | Loads an exported macro or variable from a template. |

### 2.4 Template and JSON helpers

| Entry point | Role |
| --- | --- |
| `render_template` | Renders a named template with the current app's Jinja environment. |
| `render_template_string` | Renders a template from a source string. |
| `stream_template` | Renders a template as a context-preserving stream. |
| `stream_template_string` | Renders a source string as a context-preserving stream. |
| `jsonify` | Serializes arguments with the app's JSON provider and returns a JSON `Response`. |

### 2.5 Signals

| Entry point | Role |
| --- | --- |
| `appcontext_pushed` | Sent when an application context is pushed. |
| `appcontext_popped` | Sent after an application context is popped. |
| `appcontext_tearing_down` | Sent while an application context is being torn down. |
| `before_render_template` | Sent just before a template is rendered. |
| `template_rendered` | Sent after a template has rendered. |
| `request_started` | Sent at the start of request dispatch. |
| `request_finished` | Sent after a response is finalized. |
| `request_tearing_down` | Sent while request teardown callbacks run. |
| `got_request_exception` | Sent when an unhandled request exception reaches `handle_exception`. |
| `message_flashed` | Sent when `flash` stores a message. |

---

## 3. `app.py`: The `Flask` WSGI Application

`Flask` inherits from `sansio.app.App`, which inherits from
`sansio.scaffold.Scaffold`. The IO-free base classes provide registration and
configuration behavior; `app.py` adds WSGI handling, concrete request/response
classes, IO, signals, and the request lifecycle.

### 3.1 Construction and identity

| Entry point | Role |
| --- | --- |
| `Flask(import_name, ...)` | Creates the app, initializes config, URL map, JSON provider, aborter, Jinja environment cache, CLI group, and the static-file route. |
| `default_config` | Mapping of default config keys such as `DEBUG`, `SECRET_KEY`, session settings, size limits, and template settings. |
| `request_class` / `response_class` | Classes used to construct requests and responses. |
| `session_interface` | Session backend; defaults to `SecureCookieSessionInterface`. |
| `cli` | Click `AppGroup` for app-specific CLI commands. |

### 3.2 Resources, static files, and templates

| Entry point | Role |
| --- | --- |
| `get_send_file_max_age(filename)` | Returns the cache age for a file from `SEND_FILE_MAX_AGE_DEFAULT`. |
| `send_static_file(filename)` | View used by the automatically registered static route. |
| `open_resource(resource, ...)` | Opens a read-only resource relative to `root_path`. |
| `open_instance_resource(resource, ...)` | Opens a resource relative to `instance_path`; supports writing. |
| `create_jinja_environment()` | Builds the Jinja `Environment` and injects Flask globals, filters, and JSON dumping. |
| `update_template_context(ctx, context)` | Adds app/blueprint context processors and the default context values before rendering. |
| `make_shell_context()` | Builds the namespace used by `flask shell`, including `app` and `g`. |

### 3.3 URL map and URL building

| Entry point | Role |
| --- | --- |
| `create_url_adapter(request)` | Binds the URL map to the request environment, or to `SERVER_NAME` outside a request. |
| `url_for(endpoint, ...)` | Builds a URL. Resolves relative blueprint endpoints, injects URL defaults, and delegates to `handle_url_build_error` on failure. |
| `raise_routing_exception(request)` | Internal hook that re-raises a routing exception, converting unsafe redirects into `FormDataRoutingRedirect` in debug mode. |

### 3.4 Development server and test entry points

| Entry point | Role |
| --- | --- |
| `run(host, port, debug, load_dotenv, ...)` | Runs the Werkzeug development server with reloader/debugger defaults. It calls `run_simple(host, port, self)`. |
| `test_client(...)` | Creates a `FlaskClient` for WSGI requests without a network server. |
| `test_cli_runner(...)` | Creates a `FlaskCliRunner` for testing Click commands. |
| `app_context()` | Creates an `AppContext` without request data. |
| `request_context(environ)` | Creates an `AppContext` with request data from a WSGI environ. |
| `test_request_context(...)` | Builds an environ with `testing.EnvironBuilder`, then creates a request context. |
| `wsgi_app(environ, start_response)` | The real WSGI application. Pushes context, dispatches, handles errors, sends the response, and pops context. |
| `__call__(environ, start_response)` | WSGI entry point; delegates to `wsgi_app` so middleware can wrap `app.wsgi_app`. |

### 3.5 Request lifecycle methods

| Entry point | Role |
| --- | --- |
| `preprocess_request(ctx)` | Runs URL value preprocessors, then `before_request` callbacks. A non-`None` return short-circuits dispatch. |
| `dispatch_request(ctx)` | Raises routing exceptions, handles automatic `OPTIONS`, or calls the matched view function with `view_args`. |
| `full_dispatch_request(ctx)` | Runs `request_started`, preprocessing, dispatch, exception handling, and finalization. |
| `make_default_options_response(ctx)` | Builds an automatic `OPTIONS` response with an `Allow` header. |
| `make_response(rv)` | Converts strings, bytes, iterators, dicts, lists, tuples, response objects, or WSGI callables into a `Response`. |
| `process_response(ctx, response)` | Runs `after_this_request`, blueprint/app `after_request` callbacks, then saves the session. |
| `finalize_request(ctx, rv, from_error_handler=False)` | Converts the return value, processes the response, sends `request_finished`, and optionally suppresses secondary errors. |
| `do_teardown_request(ctx, exc)` | Runs request teardown callbacks in reverse order and sends `request_tearing_down`. |
| `do_teardown_appcontext(ctx, exc)` | Runs app-context teardown callbacks in reverse order and sends `appcontext_tearing_down`. |

### 3.6 Exception handling

| Entry point | Role |
| --- | --- |
| `handle_http_exception(ctx, e)` | Finds an error handler for an `HTTPException`; returns the exception itself if no handler exists. Routing exceptions pass through unchanged. |
| `handle_user_exception(ctx, e)` | Handles a normal exception: routes `HTTPException` to `handle_http_exception`, otherwise finds an exception-class handler or re-raises. |
| `handle_exception(ctx, e)` | Last-resort handler for unhandled exceptions. Sends `got_request_exception`, re-raises when configured, or logs and produces a 500 response. |
| `log_exception(ctx, exc_info)` | Logs the exception on the app logger. |
| `trap_http_exception(e)` | Determines whether an HTTP exception should bypass normal HTTP error handling (from the sansio base). |

### 3.7 Async support

| Entry point | Role |
| --- | --- |
| `ensure_sync(func)` | Returns plain functions unchanged and wraps coroutine functions through `async_to_sync`. |
| `async_to_sync(func)` | Converts an async function to a synchronous callable, requiring the `async` extra (`asgiref`). |

---

## 4. `sansio/app.py`: The IO-Free `App` Base

This class is the application core used by Flask and by alternative frameworks
such as Quart. It must not perform IO or use Flask's global proxies.

### 4.1 Class-level configuration and extension points

| Entry point | Role |
| --- | --- |
| `aborter_class` / `make_aborter()` | Class and factory for the object used by `flask.abort`. |
| `jinja_environment` | Jinja environment class used by `create_jinja_environment`. |
| `app_ctx_globals_class` | Class used for the `g` namespace. |
| `config_class` | Class used for `app.config`. |
| `testing` | Config-backed boolean controlling test behavior. |
| `secret_key` | Config-backed secret used for signing. |
| `permanent_session_lifetime` | Config-backed session lifetime, converted to `timedelta`. |
| `json_provider_class` / `app.json` | JSON provider class and instance. |
| `jinja_options` | Options passed when creating the Jinja environment. |
| `url_rule_class` / `url_map_class` | Classes used for URL rules and the URL map. |
| `test_client_class` / `test_cli_runner_class` | Optional custom test helper classes. |
| `default_config` / `response_class` | Abstract declarations supplied by `Flask`. |

### 4.2 Application setup methods

| Entry point | Role |
| --- | --- |
| `make_config(instance_relative)` | Builds the `Config` object and installs defaults. |
| `auto_find_instance_path()` | Locates the instance folder next to the package/module. |
| `create_global_jinja_loader()` | Creates the dispatching loader for app and blueprint templates. |
| `select_jinja_autoescape(filename)` | Chooses autoescaping for HTML, XML, XHTML, and SVG templates. |
| `name` | Display name of the app, derived from `import_name`. |
| `logger` | Lazily created application logger. |
| `jinja_env` | Lazily created Jinja environment. |
| `debug` | Config-backed debug flag; setting it also updates Jinja auto-reload when unset. |
| `register_blueprint(blueprint, ...)` | Registers a blueprint and its deferred setup functions. |
| `iter_blueprints()` | Iterates registered blueprints in registration order. |
| `add_url_rule(...)` | Adds a URL rule and associates an endpoint with a view function. |

### 4.3 Template registration

| Entry point | Role |
| --- | --- |
| `template_filter` / `add_template_filter` | Register a Jinja filter by decorator or direct call. |
| `template_test` / `add_template_test` | Register a Jinja test. |
| `template_global` / `add_template_global` | Register a Jinja global. |
| `teardown_appcontext(f)` | Register a callback that runs when an application context is popped. |
| `shell_context_processor(f)` | Register a callback that extends the `flask shell` namespace. |

### 4.4 Error and URL hooks

| Entry point | Role |
| --- | --- |
| `_find_error_handler(e, blueprints)` | Internal lookup used by the exception handlers. Searches exact status code before exception class, and blueprint scope before app scope. |
| `trap_http_exception(e)` | Decides whether an HTTP exception is treated as a normal exception. |
| `should_ignore_error` | Deprecated hook; retained for compatibility. |
| `redirect(location, code=303)` | Creates a redirect using the app's response class. |
| `inject_url_defaults(endpoint, values)` | Calls URL default callbacks for the app and matching blueprints. |
| `handle_url_build_error(error, endpoint, values)` | Runs registered URL build error handlers, or re-raises `BuildError`. |

---

## 5. `sansio/scaffold.py`: Shared App/Blueprint Registration API

`Scaffold` is the common base for `Flask` and `Blueprint`. It stores routes,
callbacks, error handlers, and template loaders.

### 5.1 Static and template configuration

| Entry point | Role |
| --- | --- |
| `static_folder` | Absolute static folder path, or `None`. |
| `has_static_folder` | Whether a static folder is configured. |
| `static_url_path` | URL prefix for the static route. |
| `jinja_loader` | File-system Jinja loader for this object's template folder. |

### 5.2 Route registration

| Entry point | Role |
| --- | --- |
| `route(rule, **options)` | Decorator that registers a view function via `add_url_rule`. |
| `get`, `query`, `post`, `put`, `delete`, `patch` | Method-specific shortcuts for `route`. `query` is the newer `QUERY` method shortcut. |
| `add_url_rule(...)` | Abstract registration method implemented by `App` and `Blueprint`. |
| `endpoint(name)` | Decorator that binds a function to an endpoint added without a view function. |

### 5.3 Request, response, and template callbacks

| Entry point | Role |
| --- | --- |
| `before_request(f)` | Runs before each request in this scope. A non-`None` result short-circuits dispatch. |
| `after_request(f)` | Runs after each request in this scope and must return a response. |
| `teardown_request(f)` | Runs when the request context is popped. |
| `context_processor(f)` | Adds values to the template context. |
| `url_value_preprocessor(f)` | Modifies matched URL values before `before_request`. |
| `url_defaults(f)` | Modifies values during URL building. |
| `errorhandler(code_or_exception)` | Decorator for error handlers. |
| `register_error_handler(code_or_exception, f)` | Non-decorator error handler registration. |

### 5.4 Module helpers

| Entry point | Role |
| --- | --- |
| `setupmethod(f)` | Internal decorator that prevents setup methods from running after the app/blueprint has been finalized or registered. |
| `find_package(import_name)` | Finds an installed package prefix and import path; used for instance-path discovery. |

Internal helpers used by these methods include `_method_route`,
`_get_exc_class_and_code`, `_endpoint_from_view_func`, and
`_find_package_path`.

---

## 6. Blueprints

### 6.1 `sansio/blueprints.py`

`BlueprintSetupState` is a temporary object created during registration. It
carries `app`, `blueprint`, `options`, `first_registration`, `subdomain`,
`url_prefix`, `name`, `name_prefix`, and `url_defaults`. Its `add_url_rule`
method prefixes rules with the blueprint URL prefix and endpoint with the
blueprint name.

`Blueprint` is the IO-free blueprint implementation:

| Entry point | Role |
| --- | --- |
| `Blueprint(name, import_name, ...)` | Defines a blueprint. Names cannot be empty or contain dots. |
| `record(func)` | Records a deferred setup function to run at registration. |
| `record_once(func)` | Records a deferred function that runs only on the first registration. |
| `make_setup_state(app, options, first_registration)` | Creates a `BlueprintSetupState`. |
| `register_blueprint(blueprint, ...)` | Registers a nested blueprint. |
| `register(app, options)` | Applies all deferred functions to an app, merges callbacks, and registers nested blueprints. |
| `add_url_rule(...)` | Records a URL rule addition for registration time. |
| `app_template_filter` / `add_app_template_filter` | Register a template filter globally on the app. |
| `app_template_test` / `add_app_template_test` | Register a Jinja test globally. |
| `app_template_global` / `add_app_template_global` | Register a Jinja global globally. |
| `before_app_request(f)` | Register a before-request callback for every request. |
| `after_app_request(f)` | Register an after-request callback for every request. |
| `teardown_app_request(f)` | Register a teardown callback for every request. |
| `app_context_processor(f)` | Register a template context processor for all templates. |
| `app_errorhandler(code)` | Register an error handler for all requests. |
| `app_url_value_preprocessor(f)` | Register a URL value preprocessor for all requests. |
| `app_url_defaults(f)` | Register URL defaults for all requests. |

`Blueprint` also inherits all `Scaffold` registration methods such as `route`,
`before_request`, `after_request`, `teardown_request`, `context_processor`,
`url_value_preprocessor`, `url_defaults`, and `errorhandler`.

### 6.2 `blueprints.py`

This module provides the Flask-specific `Blueprint` subclass and re-exports
`BlueprintSetupState`.

| Entry point | Role |
| --- | --- |
| `Blueprint` | Adds a Click `cli` group and IO-based helpers. |
| `Blueprint.cli` | Click command group, named after the blueprint. |
| `get_send_file_max_age(filename)` | Reads the app's `SEND_FILE_MAX_AGE_DEFAULT` through `current_app`. |
| `send_static_file(filename)` | Serves blueprint static files with `send_from_directory`. |
| `open_resource(resource, ...)` | Opens a read-only resource relative to the blueprint root path. |

---

## 7. Contexts and Globals

### 7.1 `ctx.py`

| Entry point | Role |
| --- | --- |
| `_AppCtxGlobals` | The namespace object behind `g`. Supports attribute access, `get`, `pop`, `setdefault`, `in`, and iteration. |
| `after_this_request(f)` | Appends a response callback to the active context. Requires an active request. |
| `copy_current_request_context(f)` | Copies the active context and runs the wrapped function inside a copy. Requires an active context. |
| `has_request_context()` | True if a context is active and contains request data. |
| `has_app_context()` | True if any application context is active. |
| `AppContext(app, *, request=None, session=None)` | Holds `app`, `g`, request, session, URL adapter, flashes, and per-request response callbacks. |
| `AppContext.from_environ(app, environ)` | Builds a request and context from a WSGI environ. |
| `AppContext.has_request` | True when the context contains request data. |
| `AppContext.copy()` | Copies the context with the same request/session objects. |
| `AppContext.request` | Returns the request or raises if the context has none. |
| `AppContext.session` | Returns the session and sets `session.accessed = True`. |
| `AppContext.match_request()` | Matches the URL adapter against the request and stores the rule/view args or routing exception. |
| `AppContext.push()` | Sets the context-local, sends `appcontext_pushed`, opens the session, and performs URL matching. |
| `AppContext.pop(exc=None)` | Runs teardown, closes the request, resets the context-local, and sends `appcontext_popped`. |
| `AppContext.__enter__` / `__exit__` | Context-manager wrapper around `push`/`pop`. |

`RequestContext` is a deprecated alias for `AppContext` and will be removed in
Flask 4.0.

### 7.2 `globals.py`

| Entry point | Role |
| --- | --- |
| `app_ctx` | Proxy to the active `AppContext`. |
| `current_app` | Proxy to `app_ctx.app`. |
| `g` | Proxy to `app_ctx.g`. |
| `request` | Proxy to `app_ctx.request`; raises outside a request context. |
| `session` | Proxy to `app_ctx.session`; raises outside a request context. |
| `request_ctx` | Deprecated alias for `app_ctx`; removed in Flask 4.0. |

`_cv_app` is the underlying `ContextVar`; local proxies give useful error
messages when no context is active.

---

## 8. Request and Response Wrappers

### 8.1 `wrappers.Request`

| Entry point | Role |
| --- | --- |
| `json_module` | JSON module/provider used by request JSON parsing. |
| `url_rule` | Matched Werkzeug `Rule`, or `None`. |
| `view_args` | Matched URL variables, or `None`. |
| `routing_exception` | Exception produced while matching, if any. |
| `endpoint` | Endpoint name from the matched rule. |
| `blueprint` | Registered blueprint name for the endpoint, or `None`. |
| `blueprints` | Blueprint name chain from current blueprint upward. |
| `max_content_length` | Per-request or config-driven request body limit. |
| `max_form_memory_size` | Per-request or config-driven non-file form field limit. |
| `max_form_parts` | Per-request or config-driven multipart part count limit. |
| `on_json_loading_failed(e)` | Converts JSON parse failures into `BadRequest` outside debug mode. |

### 8.2 `wrappers.Response`

| Entry point | Role |
| --- | --- |
| `default_mimetype` | Defaults to `text/html`. |
| `json_module` | JSON support for response JSON access. |
| `autocorrect_location_header` | Disabled for Flask compatibility. |
| `max_cookie_size` | Read-only view of the `MAX_COOKIE_SIZE` config value. |

---

## 9. Helpers: `helpers.py`

| Entry point | Role |
| --- | --- |
| `get_debug_flag()` | Reads `FLASK_DEBUG` into a boolean. |
| `get_load_dotenv(default=True)` | Determines whether `.env`/`.flaskenv` loading is disabled. |
| `stream_with_context(generator_or_function)` | Wraps a generator so it runs while the request context is pushed. Can be used directly or as a decorator. |
| `make_response(*args)` | Returns a new response or delegates to `current_app.make_response`. |
| `url_for(endpoint, ...)` | Delegates to `current_app.url_for`. |
| `redirect(location, code=303, Response=None)` | Uses the app's redirect method when a context is active, otherwise Werkzeug's redirect. |
| `abort(code, ...)` | Uses the app's aborter when a context is active, otherwise Werkzeug's `abort`. |
| `get_template_attribute(template_name, attribute)` | Returns a macro or variable from a loaded template module. |
| `flash(message, category="message")` | Appends a message to `session["_flashes"]` and sends `message_flashed`. |
| `get_flashed_messages(with_categories=False, category_filter=())` | Caches and returns flashed messages for the current context, then removes them from the session. |
| `send_file(...)` | Wraps Werkzeug's file sender with Flask environ, root path, response class, and max-age configuration. |
| `send_from_directory(directory, path, ...)` | Safely joins a path beneath a trusted directory and calls `send_file`. |
| `get_root_path(import_name)` | Internal resource lookup helper; marked private in its docstring. |

Internal support: `_prepare_send_file_kwargs`, `_split_blueprint_path`, and
`_CollectErrors` (collects teardown exceptions so all teardown callbacks still
run).

---

## 10. Templating: `templating.py`

| Entry point | Role |
| --- | --- |
| `Environment` | Jinja environment subclass that installs the dispatching loader and stores the app. |
| `DispatchingJinjaLoader` | Searches the app loader first, then each blueprint loader. Supports explained loading diagnostics. |
| `DispatchingJinjaLoader.get_source(...)` | Returns template source, optionally with verbose loading diagnostics. |
| `DispatchingJinjaLoader.list_templates()` | Lists templates from the app and all blueprints. |
| `render_template(template_name_or_list, **context)` | Renders a named template using the active app context. |
| `render_template_string(source, **context)` | Renders a source string. |
| `stream_template(template_name_or_list, **context)` | Returns a context-preserving template stream iterator. |
| `stream_template_string(source, **context)` | Returns a context-preserving source-string stream iterator. |

Rendering updates the template context, sends `before_render_template`, calls
Jinja's `render` or `generate`, and sends `template_rendered`. Internal
helpers include `_default_template_ctx_processor`, `_render`, and `_stream`.

---

## 11. JSON: `json/`

### 11.1 `json/__init__.py`

| Entry point | Role |
| --- | --- |
| `dumps(obj, **kwargs)` | Serializes to a JSON string using the app provider when available, otherwise stdlib `json`. |
| `dump(obj, fp, **kwargs)` | Serializes to an open text file. |
| `loads(s, **kwargs)` | Deserializes from a string or UTF-8 bytes. |
| `load(fp, **kwargs)` | Deserializes from a file. |
| `jsonify(*args, **kwargs)` | Serializes arguments through `current_app.json.response` and returns a JSON response. |

### 11.2 `json/provider.py`

`JSONProvider` is the base extension point. It stores a weak reference to the
app and defines `dumps`, `dump`, `loads`, `load`, and `response`. Subclasses
must implement `dumps` and `loads`.

`DefaultJSONProvider` uses the standard library and adds support for dates,
UUIDs, dataclasses, and objects with `__html__`. Its configurable class
attributes are:

| Entry point | Role |
| --- | --- |
| `default` | Fallback serializer for otherwise unsupported objects. |
| `ensure_ascii` | Whether to escape non-ASCII characters. |
| `sort_keys` | Whether to sort dictionary keys. |
| `compact` | Whether response JSON omits indentation/newlines. |
| `mimetype` | Response MIME type, default `application/json`. |
| `dumps` / `loads` | Standard-library serialization/deserialization. |
| `response` | Builds a `Response`, compact by default and indented in debug mode. |

### 11.3 `json/tag.py`

This module provides compact, lossless JSON tagging used by the secure-cookie
session serializer.

| Entry point | Role |
| --- | --- |
| `JSONTag` | Base class for a tag; defines `check`, `to_json`, `to_python`, and `tag`. |
| `TagDict` | Preserves one-item dicts whose key looks like a tag. |
| `PassDict` | Recursively tags dict values. |
| `TagTuple` | Encodes tuples. |
| `PassList` | Recursively tags list values. |
| `TagBytes` | Base64-encodes bytes. |
| `TagMarkup` | Preserves `Markup`/`__html__` values. |
| `TagUUID` | Encodes UUIDs as hex. |
| `TagDateTime` | Encodes datetimes as HTTP dates. |
| `TaggedJSONSerializer` | Registers tags and provides `tag`, `untag`, `dumps`, and `loads`. |
| `TaggedJSONSerializer.register(tag_class, force=False, index=None)` | Adds a custom tag, optionally replacing an existing key or changing order. |

---

## 12. Configuration: `config.py`

| Entry point | Role |
| --- | --- |
| `Config(root_path, defaults=None)` | Dictionary-like configuration with a filesystem root for loaders. |
| `Config.from_envvar(variable_name, silent=False)` | Loads a Python config file named by an environment variable. |
| `Config.from_prefixed_env(prefix="FLASK", *, loads=json.loads)` | Loads environment variables by prefix, with JSON parsing and `__`-nested keys. |
| `Config.from_pyfile(filename, silent=False)` | Executes a Python file and imports uppercase values. |
| `Config.from_object(obj)` | Imports uppercase attributes from a module, class, or import string. |
| `Config.from_file(filename, load, silent=False, text=True)` | Loads a mapping from a file using a supplied loader such as `json.load` or `tomllib.load`. |
| `Config.from_mapping(mapping=None, **kwargs)` | Updates uppercase keys from a mapping and keyword arguments. |
| `Config.get_namespace(namespace, lowercase=True, trim_namespace=True)` | Extracts a related group of config keys into a dict. |
| `ConfigAttribute(name, get_converter=None)` | Descriptor used for config-backed app attributes such as `debug`, `testing`, and `secret_key`. |

---

## 13. Sessions: `sessions.py`

### 13.1 Session data classes

| Entry point | Role |
| --- | --- |
| `SessionMixin` | Adds `permanent`, `new`, `modified`, and `accessed` to a mapping. |
| `SecureCookieSession` | `CallbackDict` session that marks itself modified on changes. |
| `NullSession` | Read-only session used when no secret key is configured; writes raise a helpful error. |

### 13.2 Session interfaces

| Entry point | Role |
| --- | --- |
| `SessionInterface` | Base interface. Subclasses implement `open_session` and `save_session`. |
| `SessionInterface.null_session_class` | Class used for null sessions. |
| `SessionInterface.pickle_based` | Indicates whether the backend is pickle-based. |
| `SessionInterface.make_null_session(app)` | Creates a null session. |
| `SessionInterface.is_null_session(obj)` | Tests for a null session, which should not be saved. |
| `SessionInterface.get_cookie_name/domain/path/httponly/secure/samesite/partitioned(app)` | Read cookie settings from app config. |
| `SessionInterface.get_expiration_time(app, session)` | Computes permanent-session expiry. |
| `SessionInterface.should_set_cookie(app, session)` | Decides whether to write `Set-Cookie`. |
| `SecureCookieSessionInterface` | Default signed-cookie backend using `itsdangerous` and `TaggedJSONSerializer`. |
| `SecureCookieSessionInterface.get_signing_serializer(app)` | Builds the timed serializer, including fallback keys. |
| `SecureCookieSessionInterface.open_session(app, request)` | Loads and verifies the session cookie. |
| `SecureCookieSessionInterface.save_session(app, session, response)` | Deletes, sets, or leaves the session cookie and adds `Vary: Cookie` when accessed. |
| `session_json_serializer` | Shared `TaggedJSONSerializer` instance. |

---

## 14. Signals: `signals.py`

All signals are Blinker signal objects in a Flask-owned namespace.

| Entry point | Role |
| --- | --- |
| `template_rendered` | A template finished rendering. |
| `before_render_template` | A template is about to render. |
| `request_started` | Request dispatch is beginning. |
| `request_finished` | Response finalization is complete. |
| `request_tearing_down` | Request teardown callbacks are running. |
| `got_request_exception` | An unhandled exception reached `handle_exception`. |
| `appcontext_tearing_down` | App-context teardown callbacks are running. |
| `appcontext_pushed` | An app context was pushed. |
| `appcontext_popped` | An app context was popped. |
| `message_flashed` | A message was flashed. |

---

## 15. Class-Based Views: `views.py`

| Entry point | Role |
| --- | --- |
| `http_method_funcs` | Set of lowercase HTTP method names recognized by `MethodView`. |
| `View` | Base class for class-based views. Subclasses implement `dispatch_request`. |
| `View.methods` | Methods the view accepts. |
| `View.provide_automatic_options` | Whether Flask should answer `OPTIONS` automatically. |
| `View.decorators` | Decorators applied to the generated view function. |
| `View.init_every_request` | Whether to create a new instance per request (default `True`). |
| `View.as_view(name, *class_args, **class_kwargs)` | Builds a view function, attaching `view_class`, methods, and metadata. |
| `MethodView` | A `View` that dispatches to `get`, `post`, `put`, `delete`, `patch`, etc. |
| `MethodView.dispatch_request(**kwargs)` | Selects the instance method matching `request.method`, falling back from `HEAD` to `get`. |

---

## 16. CLI: `cli.py`

### 16.1 Application discovery

| Entry point | Role |
| --- | --- |
| `NoAppException` | Click usage error raised when no app can be found or loaded. |
| `find_best_app(module)` | Looks for `app`/`application`, a single `Flask` instance, or a `create_app`/`make_app` factory. |
| `find_app_by_string(module, app_name)` | Resolves `name` or `factory(args)` expressions from `--app`. |
| `prepare_import(path)` | Converts a file path into an importable module name and adds its parent to `sys.path`. |
| `locate_app(module_name, app_name, raise_if_not_found=True)` | Imports a module and returns the requested app or best match. |

### 16.2 CLI context and groups

| Entry point | Role |
| --- | --- |
| `ScriptInfo(app_import_path=None, create_app=None, set_debug_flag=True, load_dotenv_defaults=True)` | Holds app-loading information for Click commands and caches the loaded app. |
| `ScriptInfo.load_app()` | Loads the app from a factory, import path, `wsgi.py`, or `app.py`. |
| `pass_script_info` | Click decorator that supplies the `ScriptInfo` object. |
| `with_appcontext(f)` | Wraps a command callback so it runs inside an app context. |
| `AppGroup` | Click group that automatically wraps commands with `with_appcontext`. |
| `FlaskGroup` | Click group that adds default commands, plugin commands, `--app`, `--debug`, `--env-file`, and app-provided commands. |
| `FlaskGroup.get_command` / `list_commands` | Merge built-in, plugin, and app CLI commands. |
| `FlaskGroup.make_context` / `parse_args` | Set `FLASK_RUN_FROM_CLI` and eagerly process env/app options. |
| `load_dotenv(path=None, load_defaults=True)` | Loads `.flaskenv`, `.env`, or a specified env file without overriding existing variables. |
| `show_server_banner(debug, app_import_path)` | Prints startup information outside the reloader. |

### 16.3 Commands and option types

| Entry point | Role |
| --- | --- |
| `run_command` | `flask run`: loads the app and starts the Werkzeug development server. |
| `shell_command` | `flask shell`: starts an interactive Python shell with the app context and shell context. |
| `routes_command` | `flask routes`: prints registered routes, methods, hosts/subdomains, and rules. |
| `CertParamType` | Click type for `--cert` files, `adhoc`, or an imported SSL context. |
| `SeparatedPathType` | Click type for OS-path-separator-separated paths. |
| `get_version` | Click callback that prints Python, Flask, and Werkzeug versions. |
| `version_option` | `--version` option. |
| `cli` | The default `FlaskGroup` instance named `flask`. |
| `main()` | Invokes `cli.main()`. |

Option callback helpers such as `_set_app`, `_set_debug`, `_env_file_callback`,
and `_validate_key` are internal plumbing.

---

## 17. Testing: `testing.py`

| Entry point | Role |
| --- | --- |
| `EnvironBuilder` | Werkzeug environ builder that derives host, scheme, application root, and JSON dumping from a Flask app. |
| `EnvironBuilder.json_dumps(obj, **kwargs)` | Serializes request JSON with the app provider. |
| `FlaskClient` | Werkzeug test client with Flask session and context-preservation support. |
| `FlaskClient.session_transaction(...)` | Context manager for reading and writing the test client's session cookie. |
| `FlaskClient.open(...)` | Sends a test request and optionally preserves the request context for a `with` block. |
| `FlaskClient.__enter__` / `__exit__` | Enable and clean up preserved contexts. |
| `FlaskCliRunner` | Click `CliRunner` for Flask CLI commands. |
| `FlaskCliRunner.invoke(...)` | Invokes the app CLI with a `ScriptInfo` configured for the app. |

---

## 18. Logging: `logging.py`

| Entry point | Role |
| --- | --- |
| `wsgi_errors_stream` | Proxy choosing `request.environ["wsgi.errors"]` during a request and `sys.stderr` otherwise. |
| `has_level_handler(logger)` | Checks whether any handler in the logger chain handles the effective level. |
| `default_handler` | Default stream handler with Flask's log format. |
| `create_logger(app)` | Returns the app logger, sets debug level when appropriate, and installs the default handler if needed. |

---

## 19. Debug Helpers: `debughelpers.py`

These are primarily implementation/debugging aids rather than stable
application APIs.

| Entry point | Role |
| --- | --- |
| `UnexpectedUnicodeError` | Better error for unexpected text/binary data. |
| `DebugFilesKeyError` | Explains missing files when a request was not multipart. |
| `FormDataRoutingRedirect` | Explains a routing redirect that would discard a form body in debug mode. |
| `attach_enctype_error_multidict(request)` | Patches `request.files` to raise `DebugFilesKeyError` with useful context. |
| `explain_template_loading_attempts(app, template, attempts)` | Logs which template loaders were tried and what they returned. |

---

## 20. Typing: `typing.py`

| Entry point | Role |
| --- | --- |
| `ResponseValue` | Values that can be converted directly to a response body. |
| `HeaderValue` | A single HTTP header value. |
| `HeadersValue` | Headers as a mapping, sequence, or Werkzeug `Headers`. |
| `ResponseReturnValue` | Full view return union, including body/status/headers tuples and WSGI callables. |
| `ResponseClass` | Type variable bounded by Werkzeug `Response`. |
| `AppOrBlueprintKey` | `str` blueprint name or `None` for app scope. |
| `AfterRequestCallable` | Sync or async after-request callback. |
| `BeforeFirstRequestCallable` | Sync or async first-request callback. |
| `BeforeRequestCallable` | Sync or async before-request callback. |
| `ShellContextProcessorCallable` | Shell namespace callback. |
| `TeardownCallable` | Sync or async teardown callback. |
| `TemplateContextProcessorCallable` | Sync or async template context callback. |
| `TemplateFilterCallable`, `TemplateGlobalCallable`, `TemplateTestCallable` | Jinja filter/global/test callables. |
| `URLDefaultCallable`, `URLValuePreprocessorCallable` | URL building and matching callbacks. |
| `ErrorHandlerCallable` | Sync or async error handler. |
| `RouteCallable` | Sync or async view function. |

---

## 21. `__main__.py`

| Entry point | Role |
| --- | --- |
| Module execution | Imports `cli.main` and calls it, enabling `python -m flask`. |

---

# 22. HTTP Request Lifecycle: From Application Entry to Response

There are several ways an HTTP request enters Flask:

1. **Production/development WSGI server:** calls the application object as
   `app(environ, start_response)`, which invokes `Flask.__call__`.
2. **Development server through `app.run()`:** calls
   `werkzeug.serving.run_simple(host, port, self)` (`app.py:745-748`), which
   treats `self` as the WSGI app.
3. **Development server through `flask run`:** `run_command` loads the app and
   calls `run_simple(host, port, app, ...)` (`cli.py:982-992`).
4. **Test client:** `FlaskClient.open` uses Werkzeug's test client, which calls
   the app's WSGI interface without a network server.

All of these converge on the same WSGI entry point.

## 22.1 The call chain at a glance

```text
WSGI server
  -> Flask.__call__                         app.py:1618
    -> Flask.wsgi_app                       app.py:1566
      -> Flask.request_context              app.py:1501
        -> AppContext.from_environ          ctx.py:339
          -> Request(environ)               wrappers.py:18
          -> AppContext.__init__            ctx.py:300
            -> Flask.create_url_adapter     app.py:507
      -> AppContext.push                    ctx.py:416
        -> appcontext_pushed signal
        -> AppContext._get_session          ctx.py:381
          -> SessionInterface.open_session  sessions.py:249
        -> AppContext.match_request         ctx.py:405
          -> MapAdapter.match
      -> Flask.full_dispatch_request        app.py:992
        -> request_started signal
        -> Flask.preprocess_request         app.py:1366
          -> url_value_preprocessors
          -> before_request callbacks
        -> Flask.dispatch_request           app.py:966
          -> Flask.raise_routing_exception  app.py:560
          -> Flask.make_default_options_response
          -> ensure_sync(view_functions[endpoint])(**view_args)
             -> View.as_view / MethodView.dispatch_request  views.py:86,182
        -> on exception: Flask.handle_user_exception  app.py:865
          -> Flask.handle_http_exception    app.py:830
      -> Flask.finalize_request             app.py:1021
        -> Flask.make_response              app.py:1224
          -> app.json.response              json/provider.py:89
        -> Flask.process_response           app.py:1394
          -> after_this_request callbacks
          -> after_request callbacks (reverse order)
          -> SessionInterface.save_session  sessions.py:263
        -> request_finished signal
      -> Response.__call__(environ, start_response)
      -> AppContext.pop                     ctx.py:446
        -> Flask.do_teardown_request        app.py:1420
          -> request_tearing_down signal
        -> request.close()
        -> Flask.do_teardown_appcontext     app.py:1453
          -> appcontext_tearing_down signal
        -> appcontext_popped signal
```

If an exception escapes `full_dispatch_request`, `wsgi_app` catches it and calls
`Flask.handle_exception` (`app.py:897`), which always ends in
`finalize_request(..., from_error_handler=True)`.

## 22.2 Step 1: WSGI entry and context creation

`Flask.__call__` is deliberately thin: it forwards to `wsgi_app` so that
middleware can replace `app.wsgi_app` without losing the application object.

`wsgi_app` first builds a request context:

```python
ctx = self.request_context(environ)
```

`request_context` calls `AppContext.from_environ`, which:

1. Constructs `Request(environ)` using `app.request_class`.
2. Sets `request.json_module = app.json`.
3. Calls `AppContext.__init__`.

`AppContext.__init__` creates the `g` namespace, initializes the session
holder and per-request callback lists, and creates the URL adapter with
`app.create_url_adapter(request)`. `create_url_adapter` applies trusted-host
handling, binds to the WSGI environ with host/subdomain matching rules, and may
store a routing exception if binding fails.

At this point the request object exists, but it has not yet been matched to a
URL rule.

## 22.3 Step 2: Push, session open, and routing

`wsgi_app` calls `ctx.push()` inside its main `try` block. `AppContext.push`
does the following:

1. Increments the nested push counter. Re-pushing an already active context
   does not repeat setup or signals.
2. Sets `_cv_app` to this context, making `current_app`, `g`, `request`, and
   `session` proxies resolve to it.
3. Sends `appcontext_pushed`.
4. For a request context, opens the session through
   `app.session_interface.open_session` and caches it. The default
   `SecureCookieSessionInterface` verifies the signed cookie with
   `itsdangerous` and returns a `SecureCookieSession`, or a null session if
   no signing key exists.
5. Calls `match_request()` if a URL adapter exists. `match_request` calls
   `url_adapter.match(return_rule=True)` and stores either
   `request.url_rule` plus `request.view_args`, or a routing exception such as
   `NotFound`, `MethodNotAllowed`, or `RequestRedirect` on
   `request.routing_exception`.

Routing happens after the session is opened so custom URL converters can use
session data.

## 22.4 Step 3: Full dispatch and preprocessing

`wsgi_app` calls `Flask.full_dispatch_request(ctx)`. That method:

1. Marks `_got_first_request = True`.
2. Sends `request_started`.
3. Calls `preprocess_request(ctx)`.
4. If preprocessing returns `None`, calls `dispatch_request(ctx)`.
5. Catches any exception from those steps and passes it to
   `handle_user_exception`.
6. Passes the resulting value to `finalize_request`.

`preprocess_request` runs callbacks in app-to-inner-blueprint order:

1. URL value preprocessors for the app and each blueprint in
   `request.blueprints`.
2. `before_request` callbacks for the app and each blueprint.

If any `before_request` callback returns a non-`None` value, that value becomes
the response value and the view is not called.

## 22.5 Step 4: Dispatch to the view

`dispatch_request` handles three cases:

1. **Routing exception:** if `request.routing_exception` is set,
   `raise_routing_exception` raises it. In debug mode, a redirect that would
   discard a form body is converted into `FormDataRoutingRedirect`. Otherwise
   the HTTP exception is handled later by `handle_user_exception` and
   `handle_http_exception`.
2. **Automatic `OPTIONS`:** if the matched rule provides automatic options and
   the method is `OPTIONS`, `make_default_options_response` builds a response
   with the allowed methods.
3. **Normal view call:**

   ```python
   self.ensure_sync(self.view_functions[rule.endpoint])(**view_args)
   ```

   `ensure_sync` leaves normal functions alone and converts coroutine
   functions through `async_to_sync`.

For class-based views, the registered callable is the function produced by
`View.as_view`. It creates or reuses an instance and calls
`View.dispatch_request`; `MethodView.dispatch_request` selects the method named
after the HTTP method, with `HEAD` falling back to `get`.

The view may return a string, bytes, dict, list, iterator, response object, a
`(body, status, headers)` tuple, or a WSGI callable. It does not need to build a
`Response` itself.

## 22.6 Step 5: Exception handling branches

`full_dispatch_request` catches exceptions from preprocessing and dispatch and
calls `handle_user_exception`:

- `BadRequestKeyError` is marked for a detailed message in debug mode or when
  `TRAP_BAD_REQUEST_ERRORS` is enabled.
- If the exception is an `HTTPException` and `trap_http_exception` returns
  false, it goes to `handle_http_exception`.
- Otherwise Flask looks for an error handler by exception class. If none is
  found, the original exception is re-raised.

`handle_http_exception`:

- Returns exceptions without a status code unchanged.
- Returns `RoutingException` unchanged because it is an internal control-flow
  exception.
- Searches for a handler using `_find_error_handler(e, request.blueprints)`.
  The search prefers a specific status code over an exception-class fallback,
  and blueprint scope before app scope.
- Calls the handler through `ensure_sync`, or returns the exception itself if
  no handler exists.

If an exception escapes `full_dispatch_request` or is re-raised by
`handle_user_exception`, `wsgi_app` calls `handle_exception`:

1. Sends `got_request_exception`.
2. Re-raises when propagation is enabled by `PROPAGATE_EXCEPTIONS`, testing, or
   debug mode.
3. Otherwise logs the original exception with `log_exception`.
4. Creates `InternalServerError(original_exception=e)`.
5. Looks for a handler for the 500 error, including a registered
   `InternalServerError`/`500` handler.
6. Calls `finalize_request(..., from_error_handler=True)` so `after_request`
   callbacks, session saving, and `request_finished` still run while secondary
   errors are logged instead of raised.

## 22.7 Step 6: Response construction and finalization

`finalize_request` is used for both successful and error responses:

1. `make_response(rv)` normalizes the view return value:
   - Tuples are unpacked into body/status/headers.
   - Strings, bytes, bytearrays, and iterators become `response_class`
     instances.
   - Dicts and lists go through `app.json.response` and become JSON.
   - Werkzeug response objects and WSGI callables are coerced with
     `response_class.force_type`.
   - Status and headers from a tuple are applied to the response.
2. `process_response(ctx, response)`:
   - Runs `after_this_request` callbacks.
   - Runs blueprint and app `after_request` callbacks in reverse registration
     order, with the app scope last.
   - Saves the session unless it is a null session. The default interface
     deletes empty modified sessions, sets permanent-session expiry, and adds
     `Vary: Cookie` when the session was accessed.
3. Sends `request_finished`.

## 22.8 Step 7: WSGI response and context teardown

`wsgi_app` calls:

```python
return response(environ, start_response)
```

The Werkzeug `Response` writes the status line and headers through
`start_response` and returns the body iterable. Flask's `finally` block then:

1. Preserves the context for the interactive debugger or test client if the
   environ requests it.
2. Clears the preserved error if the deprecated `should_ignore_error` hook says
   to ignore it.
3. Calls `ctx.pop(error)`.

`AppContext.pop` performs teardown only after the context's nested push count
returns to zero:

1. `do_teardown_request(ctx, exc)` runs request teardown callbacks for
   blueprints and the app in reverse order and sends `request_tearing_down`.
   Errors from all callbacks are collected and raised together afterward.
2. `request.close()` closes request resources.
3. `do_teardown_appcontext(ctx, exc)` runs app-context teardown callbacks in
   reverse order and sends `appcontext_tearing_down`.
4. The context-local is reset.
5. `appcontext_popped` is sent.

Because `wsgi_app` may return a streaming body before the body is consumed, a
generator that needs `request`, `session`, or `g` must be wrapped in
`stream_with_context`; otherwise the context may already be popped when the
generator runs.

## 22.9 Signal order for a successful request

For a normal request with no errors:

```text
appcontext_pushed
request_started
before_render_template      (only if a template is rendered)
template_rendered           (only if a template is rendered)
message_flashed             (only if flash is called)
request_finished
request_tearing_down
appcontext_tearing_down
appcontext_popped
```

For an unhandled error, `got_request_exception` is sent between request
processing and the final 500 response; `request_finished`, teardown signals,
and `appcontext_popped` still follow.

---

## 23. Entry-Point Cheat Sheet

### By user task

| Task | Primary entry points |
| --- | --- |
| Create an app | `Flask(__name__)` |
| Register a route | `@app.route`, `app.add_url_rule`, `@app.get/post/...` |
| Register callbacks | `before_request`, `after_request`, `teardown_request`, `context_processor`, `errorhandler` |
| Read request data | `flask.request`, `Request` attributes and properties |
| Build a response | Return a value from a view, `make_response`, `jsonify`, `redirect`, `abort`, `send_file` |
| Build URLs | `url_for` / `app.url_for` |
| Use a session | `flask.session`, `SessionInterface`, `SecureCookieSessionInterface` |
| Render templates | `render_template`, `render_template_string`, `stream_template`, `stream_template_string` |
| Serialize JSON | `jsonify`, `flask.json.dumps/loads/dump/load`, `JSONProvider` |
| Manage context | `app_context`, `test_request_context`, `has_app_context`, `has_request_context`, `copy_current_request_context`, `after_this_request` |
| Group routes | `Blueprint`, `app.register_blueprint` |
| Add class-based views | `View.as_view`, `MethodView` |
| Develop and test | `app.run`, `flask run`, `app.test_client`, `app.test_cli_runner`, `FlaskClient`, `FlaskCliRunner` |
| Observe lifecycle | Signals from `flask.signals`, re-exported from `flask` |

### The minimum request-path reading order

1. `app.py:1618` — `Flask.__call__`
2. `app.py:1566` — `Flask.wsgi_app`
3. `app.py:1501` — `Flask.request_context`
4. `ctx.py:339` — `AppContext.from_environ`
5. `ctx.py:416` — `AppContext.push`
6. `ctx.py:405` — `AppContext.match_request`
7. `app.py:992` — `Flask.full_dispatch_request`
8. `app.py:1366` — `Flask.preprocess_request`
9. `app.py:966` — `Flask.dispatch_request`
10. `app.py:1224` — `Flask.make_response`
11. `app.py:1394` — `Flask.process_response`
12. `app.py:1021` — `Flask.finalize_request`
13. `ctx.py:446` — `AppContext.pop`

The error branch is:

1. `app.py:865` — `Flask.handle_user_exception`
2. `app.py:830` — `Flask.handle_http_exception`
3. `app.py:897` — `Flask.handle_exception`
4. `app.py:1021` — `Flask.finalize_request` with `from_error_handler=True`
