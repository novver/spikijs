/**
 * SPIKI - Lightweight Binding Framework
 */

(function () {
"use strict";

var spiki = (() => {
    var nullObj = () => Object.create(null);
    var cmpReg = nullObj();
    var scheduler = [];
    var isFlushing = false;
    var activeEffect = null;
    var pauseTracking = false;
    var globalStore;
    var resolved = Promise.resolve();
    var NO_VAL = {};
    var has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

    var captureEvents = { blur:1, focus:1, scroll:1, load:1, error:1, mouseenter:1, mouseleave:1, toggle:1 };

    // Queue an effect once; flush all queued effects in a microtask.
    var nextTick = (fn) => {
        if (fn._q) return;
        fn._q = true;
        scheduler.push(fn);
        if (!isFlushing) {
            isFlushing = true;
            resolved.then(() => {
                var queue = scheduler;
                scheduler = [];
                isFlushing = false;
                for (var i = 0; i < queue.length; i++) {
                    queue[i]._q = false;
                    queue[i]();
                }
            });
        }
    };

    // Resolve a binding path to its parent object and last key.
    var parentOf = (scope, path) => {
        if (typeof path === 'string') return scope;
        var ctx = scope, i = 0;
        while (i < path.length - 1 && ctx) ctx = ctx[path[i++]];
        return ctx;
    };
    var lastKey = (path) => typeof path === 'string' ? path : path[path.length - 1];

    var warnUndefined = (path) => console.warn('[spikijs] Property undefined: ' +
        (Array.isArray(path) ? path.join('.') : path));

    // Read a path value; warn when the property is undefined.
    var evalPath = (scope, path) => {
        var ctx = parentOf(scope, path);
        var val = ctx && ctx[lastKey(path)];
        if (val === undefined) warnUndefined(path);
        return { ctx: ctx, val: val };
    };
    // Call the function at a path with its parent as `this`.
    var callPath = (scope, path, arg) => {
        var res = evalPath(scope, path);
        if (typeof res.val === 'function') return res.val.call(res.ctx, arg);
    };
    // Replace an element with an empty text anchor for s-if/s-for.
    var marker = (el) => {
        var end = document.createTextNode('');
        el.replaceWith(end);
        return end;
    };

    // Longest increasing subsequence: rows that need not move.
    var getLIS = (arr) => {
        var p = arr.slice(), res = [], i, j, u, v, c;
        for (i = 0; i < arr.length; i++) {
            var arrI = arr[i];
            if (arrI < 0) continue;
            if (!res.length) { res.push(i); continue; }
            j = res[res.length - 1];
            if (arr[j] < arrI) { p[i] = j; res.push(i); continue; }
            u = 0; v = res.length - 1;
            while (u < v) {
                c = (u + v) >> 1;
                arr[res[c]] < arrI ? u = c + 1 : v = c;
            }
            if (arrI < arr[res[u]]) {
                if (u > 0) p[i] = res[u - 1];
                res[u] = i;
            }
        }
        u = res.length; v = res[u - 1];
        while (u-- > 0) { res[u] = v; v = p[v]; }
        return res;
    };

    // Mutating array methods notify the list version dependency.
    var arrMethods = ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse'];
    var arrInst = nullObj();

    var mi = arrMethods.length;
    while (mi--) {
        const method = arrMethods[mi];
        arrInst[method] = function(...args) {
            var oldLen = this.length;
            pauseTracking = true;
            try { return Array.prototype[method].apply(this, args); }
            finally {
                pauseTracking = false;
                trigger(this, '_v');
                if (this.length !== oldLen) trigger(this, 'length');
            }
        };
    }

    // Subscribe the running effect to one property dependency.
    var track = (target, key) => {
        var deps = target._d;
        if (!activeEffect) return deps && deps[key];
        deps = deps || (Object.defineProperty(target, '_d', {
            value: nullObj(), writable: true
        }), target._d);
        var dep = deps[key] || (deps[key] = new Set());
        if (dep.v === undefined) { dep.v = 0; dep.t = target; dep.k = key; }
        if (!dep.has(activeEffect)) {
            dep.add(activeEffect);
            activeEffect.d.push(dep);
            activeEffect.v.push(dep.v);
        }
        return dep;
    };

    var notify = (dep) => {
        for (var effect of dep) effect.s ? effect.s(effect) : effect();
    };

    // Bump a dependency version and notify its effects.
    var trigger = (target, key) => {
        if (!pauseTracking && target._d && target._d[key]) {
            var dep = target._d[key];
            dep.v = (dep.v || 0) + 1;
            notify(dep);
        }
    };

    // Unsubscribe an effect; on dispose, drop empty dependencies.
    var cleanup = (runner, dispose) => {
        var i = runner.d.length;
        while (i--) {
            var dep = runner.d[i];
            dep.delete(runner);
            if (dispose && !dep.size) {
                if (dep.c && dep.c.r) { cleanup(dep.c.r, true); dep.c.a = false; }
                if (dep.t && dep.t._d && dep.t._d[dep.k] === dep) delete dep.t._d[dep.k];
            }
        }
        runner.d.length = 0;
        if (runner.v) runner.v.length = 0;
    };

    // Run fn while recording every property it reads.
    var runTracked = (runner, fn) => {
        cleanup(runner);
        var prev = activeEffect;
        activeEffect = runner;
        try { return fn(); } finally { activeEffect = prev; }
    };

    // Reactive effect: rerun only when a dependency value changed.
    var effect = (fn, sched) => {
        var runner = () => {
            if (runner.x) return;
            if (runner.r) {
                var changed = false;
                for (var i = 0; i < runner.d.length; i++) {
                    var dep = runner.d[i];
                    if (dep.c && dep.c.d && dep.c.r) dep.c.r();
                    if (dep.v !== runner.v[i]) changed = true;
                }
                if (!changed) return;
            }
            runTracked(runner, () => { fn(); runner.r = true; });
        };
        runner.d = [];
        runner.v = [];
        runner.s = sched;
        runner();
        return () => { runner.x = true; cleanup(runner, true); };
    };

    var isPlain = (o) => o && typeof o === 'object' && (!o.constructor || o.constructor === Object || Array.isArray(o));
    var wrap = (v) => isPlain(v) ? makeReactive(v) : v;
    var addEffect = (arr, fn) => arr.push(effect(fn, nextTick));

    // Deep reactivity via Proxy; getters act as cached computeds.
    var makeReactive = (obj) => {
        if (!isPlain(obj) || obj._y) return obj;
        if (has(obj, '_p')) return obj._p;

        var isArr = Array.isArray(obj);
        var proxy = new Proxy(obj, {
            get: (target, key, receiver) => {
                if (typeof key !== 'string') return Reflect.get(target, key, receiver);
                if (key === '_y') return receiver === target._p;
                if (key === '_t') return target;
                if (key === '_d' || key === '_i' || key === '_c') return target[key];
                if (isArr && arrInst[key]) return arrInst[key];

                var comp = target._c && has(target._c, key) ? target._c[key] : null;
                var desc = comp && receiver === target._p ? null
                    : Object.getOwnPropertyDescriptor(target, key);
                if (desc && desc.get && receiver !== target._p) {
                    // Inherited getter: `this` differs per row, so skip
                    // the shared cache and evaluate it for this scope.
                    return wrap(desc.get.call(receiver));
                }
                if (!comp && desc && desc.get) {
                    var r = () => runTracked(r, () => {
                        var old = comp.v, had = comp.h;
                        comp.v = desc.get.call(receiver);
                        comp.h = true;
                        comp.d = false;
                        comp.e = r.d.length > 0;
                        comp.a = comp.e;
                        if (had && comp.v !== old && comp.p) comp.p.v++;
                    });
                    r.d = [];
                    r.v = [];
                    r.s = () => {
                        if (!comp.d) {
                            comp.d = true;
                            if (comp.p && comp.p.size) notify(comp.p);
                            else { cleanup(r, true); comp.a = false; }
                        }
                    };
                    comp = (target._c = target._c || nullObj())[key] = { d: true, r: r };
                }
                if (comp) {
                    if (comp.d || (comp.h && comp.e && !comp.a)) comp.r();
                    var dep = track(target, key);
                    if (dep) { dep.c = comp; comp.p = dep; }
                    return wrap(comp.v);
                }
                if (desc) {
                    track(target, key);
                    return wrap(target[key]);
                }
                // Track missing keys so adding them later triggers effects.
                if (!(key in target)) track(target, key);
                return wrap(Reflect.get(target, key, receiver));
            },
            set: (target, key, val, receiver) => {
                var old = target[key];
                var hadKey = isArr ? Number(key) < target.length : has(target, key);

                if (target._i && !hadKey) {
                    var proto = Object.getPrototypeOf(target);
                    while (proto && proto !== Object.prototype) {
                        var rawProto = proto._t || proto;
                        if (has(rawProto, key)) {
                            proto[key] = val;
                            return true;
                        }
                        proto = Object.getPrototypeOf(rawProto);
                    }
                }

                if (hadKey && val === old) {
                    var desc = Object.getOwnPropertyDescriptor(target, key);
                    if (desc && 'value' in desc) return true;
                }
                var res = Reflect.set(target, key, val, receiver);
                if (!pauseTracking && res && (!hadKey || val !== old)) {
                    trigger(target, key);
                    if (isArr) {
                        trigger(target, '_v');
                        if (!hadKey && key !== 'length') trigger(target, 'length');
                    } else if (!hadKey) trigger(target, '_k');
                }
                return res;
            },
            deleteProperty: (target, key) => {
                var hadKey = has(target, key);
                var res = Reflect.deleteProperty(target, key);
                if (res && hadKey) {
                    trigger(target, key);
                    trigger(target, isArr ? '_v' : '_k');
                }
                return res;
            },
            ownKeys: (target) => {
                track(target, isArr ? '_v' : '_k');
                return Reflect.ownKeys(target);
            }
        });

        Object.defineProperty(obj, '_p', { value: proxy });
        return proxy;
    };

    globalStore = makeReactive({});

    // DOM writers for bindings; class merges static and bound classes.
    var domOps = Object.create(null);
    domOps.text = (el, val) => { el.textContent = val == null ? '' : val; };
    domOps.html = (el, val) => { el.innerHTML = val == null ? '' : val; };
    domOps.value = (el, val) => {
        if (el.type === 'checkbox') el.checked = !!val;
        else if (el.type === 'radio') el.checked = (el.value == val);
        else {
            if (el.tagName === 'SELECT') el._v = val;
            if (el.value != val) el.value = val == null ? '' : val;
        }
    };
    domOps.attr = (el, val, name) => {
        if (val == null || val === false) el.removeAttribute(name);
        else el.setAttribute(name, val === true ? '' : String(val));
    };
    domOps.class = (el, val) => {
        if (!el._b) {
            var base = (el._n || '').split(/\s+/);
            el._b = [];
            for (var i = 0; i < base.length; i++) if (base[i]) el._b.push(base[i]);
        }
        var set = new Set(el._b);
        if (typeof val === 'string') {
            var parts = val.split(/\s+/);
            for (var i = 0; i < parts.length; i++) if (parts[i]) set.add(parts[i]);
        } else if (val) {
            for (var k in val) val[k] ? set.add(k) : set.delete(k);
        }
        var res = '';
        for (var c of set) res += (res ? ' ' : '') + c;
        if (el._lc !== res) { el._lc = res; el.setAttribute('class', res); }
    };

    var parsePath = (v) => v.indexOf('.') === -1 ? v : v.split('.');
    var add = (o, k, v) => (o[k] || (o[k] = [])).push(v);
    var runCleanups = (arr) => { var i = arr.length; while (i--) arr[i](); };
    var eachChild = (el, fn) => {
        var child = el.firstElementChild, idx = 0;
        while (child) {
            var next = child.nextElementSibling;
            fn(child, idx++);
            child = next;
        }
    };

    // Parse a template once into a reusable plan (rows share it).
    var compilePlan = (el, isRoot, ignoreIf) => {
        if (el.nodeType !== 1 || el.hasAttribute('s-ignore')) return null;
        if (!isRoot && el.hasAttribute('s-data')) return { k: 'cmp' };

        var directiveIf = !ignoreIf && el.getAttribute('s-if');
        if (directiveIf) {
            var neg = directiveIf[0] === '!';
            return {
                k: 'if',
                p: parsePath(neg ? directiveIf.slice(1) : directiveIf),
                n: neg,
                s: compilePlan(el, true, true)
            };
        }

        var directiveFor = el.tagName === 'TEMPLATE' && el.getAttribute('s-for');
        if (directiveFor) {
            var inIdx = directiveFor.indexOf(' in ');
            if (inIdx === -1) return null;
            var leftParts = directiveFor.slice(0, inIdx).trim().replace(/[()]/g, '').split(',');
            var keyAttr = el.getAttribute('s-key');
            var nodes = el.content.childNodes;
            var rowPlans = new Array(nodes.length);
            var i = nodes.length;
            while (i--) {
                rowPlans[i] = nodes[i].nodeType === 1 ? compilePlan(nodes[i], false) : null;
            }
            return {
                k: 'for',
                a: leftParts[0].trim(),
                ia: leftParts[1] ? leftParts[1].trim() : null,
                lp: parsePath(directiveFor.slice(inIdx + 4).trim()),
                kp: keyAttr ? parsePath(keyAttr) : null,
                rp: rowPlans
            };
        }

        var plan = { k: 'el' };
        var attrs = el.attributes;
        var i = attrs.length;
        while (i--) {
            var attrName = attrs[i].name;
            var attrValue = attrs[i].value;
            if (attrName === 'class') { plan.cls = attrValue; continue; }
            if (attrName.charCodeAt(0) === 58) { // :attr
                var neg = attrValue.charCodeAt(0) === 33;
                add(plan, 'b', {
                    t: 'attr', n: attrName.slice(1),
                    p: parsePath(neg ? attrValue.slice(1) : attrValue), g: neg
                });
            } else if (attrName.charCodeAt(0) === 115 && attrName.charCodeAt(1) === 45) { // s-*
                var type = attrName.slice(2);
                if (type === 'data' || type === 'if' || type === 'for' ||
                    type === 'key' || type === 'ignore') continue;
                if (type === 'ref') { add(plan, 'r', attrValue); continue; }
                var path = parsePath(attrValue);
                if (type === 'init' || type === 'destroy' || type === 'effect') {
                    add(plan, 'o', { t: type, p: path });
                } else if (type === 'model') {
                    add(plan, 'b', { t: 'value', p: path });
                    var evt = (el.type === 'checkbox' || el.type === 'radio' || el.tagName === 'SELECT')
                        ? 'change' : 'input';
                    add(plan, 'h', { t: evt, p: path, m: 1 });
                } else {
                    add(plan, domOps[type] ? 'b' : 'h', { t: type, p: path });
                }
            }
        }

        var children = [], anyChild = false;
        eachChild(el, (child) => {
            var childPlan = compilePlan(child, false);
            if (childPlan) anyChild = true;
            children.push(childPlan);
        });
        if (anyChild) plan.c = children;

        if (!plan.b && !plan.h && !plan.o && !plan.r && !plan.c) {
            return null;
        }
        return plan;
    };

    // Create a component instance: state, scope, events, cleanups.
    var mount = (rootElement, parentScope) => {
        if (rootElement._m) return rootElement._m;

        var name = rootElement.getAttribute('s-data');
        if (!cmpReg[name]) return;

        var data = cmpReg[name]();
        if (parentScope) Object.setPrototypeOf(data, parentScope);

        var state = makeReactive(data);
        state.$refs = {};
        state.$root = rootElement;
        state.$store = globalStore;
        state.$parent = parentScope;

        var cleanups = [];
        var listeners = nullObj();

        // One delegated listener per event type for the component.
        var handle = (event) => {
            var target = event.target;
            var type = event.type;
            if (type === 'compositionstart') { target._c = true; return; }
            if (type === 'compositionend') { target._c = false; type = 'input'; }
            else if (type === 'input' && target._c) return;
            var limit = rootElement.parentNode;

            while (target && target !== limit && !event.cancelBubble) {
                var handlers = target._h && target._h[type];

                if (handlers) {
                    var scope = target._s;
                    if (!scope || scope.$root !== state.$root) {
                        target = target.parentNode;
                        continue;
                    }
                    var i = handlers.length;
                    while (i--) {
                        var handler = handlers[i];
                        var path = handler.p;

                        if (handler.m) {
                            var val = target.type === 'checkbox' ? target.checked : target.value;
                            if (target.type === 'number' || target.type === 'range') {
                                val = val === '' ? '' : +val;
                            }
                            var ctx = parentOf(scope, path);
                            if (ctx) ctx[lastKey(path)] = val;
                        } else {
                            Object.defineProperty(event, 'currentTarget', {
                                configurable: true, value: target
                            });
                            callPath(scope, path, event);
                        }
                        if (event.cancelBubble) break;
                    }
                }
                target = target.parentNode;
            }
        };

        var addListen = (type) => {
            if (!listeners[type]) {
                listeners[type] = true;
                rootElement.addEventListener(type, handle, !!captureEvents[type]);
            }
        };

        // Write a binding only when its primitive value changed.
        var runBinding = (binding, el, scope) => {
            var ctx = parentOf(scope, binding.p);
            var val = ctx && ctx[lastKey(binding.p)];
            if (val === undefined) warnUndefined(binding.p);
            if (typeof val === 'function') val = val.call(ctx, el);
            if (binding.t === 'attr' && binding.g) val = !val;
            if (val === binding._v && (val === null || typeof val !== 'object')) return;
            binding._v = val;
            if (binding.t === 'attr') {
                if (binding.n === 'class') domOps.class(el, val);
                else domOps.attr(el, val, binding.n);
            } else {
                domOps[binding.t](el, val);
            }
        };

        // Instantiate a plan; nodes keeps s-for row nodes in sync.
        var applyPlan = (plan, el, scope, parentCleanups, nodes) => {
            if (!plan) return;

            if (plan.k === 'cmp') {
                nodes && nodes.push(el);
                var component = mount(el, scope);
                if (component) parentCleanups.push(component.unmount);
                return;
            }

            if (plan.k === 'if') {
                var end = marker(el);
                nodes && nodes.push(end);
                var active = null;
                var cBranch = [];
                parentCleanups.push(() => runCleanups(cBranch));
                addEffect(parentCleanups, () => {
                    var show = evalPath(scope, plan.p).val;
                    if (plan.n) show = !show;
                    if (show) {
                        if (!active) {
                            active = el.cloneNode(true);
                            active.removeAttribute('s-if');
                            applyPlan(plan.s, active, scope, cBranch);
                            end.parentNode.insertBefore(active, end);
                            nodes && nodes.splice(nodes.indexOf(end), 0, active);
                        }
                    } else if (active) {
                        runCleanups(cBranch); cBranch.length = 0;
                        nodes && nodes.splice(nodes.indexOf(active), 1);
                        active.remove(); active = null;
                    }
                });
                return;
            }

            if (plan.k === 'for') {
                var alias = plan.a, idxAlias = plan.ia;
                var listPath = plan.lp, keyPath = plan.kp;
                var end = marker(el);
                nodes && nodes.push(end);
                var nodePool = new Map();
                var gen = 0;
                var selCache;
                parentCleanups.push(() => {
                    for (var row of nodePool.values()) runCleanups(row.c);
                    nodePool.clear();
                });
                addEffect(parentCleanups, () => {
                    var list = evalPath(scope, listPath).val || [];
                    if (typeof list === 'number') {
                        var count = Math.max(0, Math.floor(list));
                        list = new Array(count);
                        var i = count;
                        while (i--) list[i] = i + 1;
                    }
                    var isArr = Array.isArray(list);
                    var rawList = (list && typeof list === 'object') ? (list._t || list) : list;
                    var keys = null;
                    if (isArr) {
                        track(rawList, '_v');
                    } else {
                        keys = Object.keys(rawList);
                        if (rawList && typeof rawList === 'object') {
                            track(rawList, '_k');
                            var ki = keys.length;
                            while (ki--) track(rawList, keys[ki]);
                        }
                    }
                    var len = isArr ? rawList.length : keys.length;

                    gen++;
                    var newRows = new Array(len);
                    var seqIndices = new Array(len);
                    var newIndices = [];
                    var moved = false, maxOldIdx = 0;

                    for (var i = 0; i < len; i++) {
                        var key = isArr ? i : keys[i];
                        var item = rawList[key];
                        var unique = key;
                        if (keyPath) {
                            var kctx = parentOf(item, keyPath);
                            var kv = kctx ? kctx[lastKey(keyPath)] : null;
                            unique = kv == null ? key : kv;
                        }
                        var row = nodePool.get(unique);
                        if (row && row.g === gen) {
                            unique = String(unique) + '_' + i;
                            row = nodePool.get(unique);
                        }
                        if (row) {
                            if (row.r[alias] !== item) row.s[alias] = item;
                            if (idxAlias && row.r[idxAlias] !== key) row.s[idxAlias] = key;
                            seqIndices[i] = row.o;
                            row.o < maxOldIdx ? (moved = true) : (maxOldIdx = row.o);
                        } else {
                            var clone = el.content.cloneNode(true);
                            var rowData = Object.create(scope);
                            Object.defineProperty(rowData, '_i', { value: true });
                            rowData[alias] = item; if (idxAlias) rowData[idxAlias] = key;
                            var rowScope = makeReactive(rowData);
                            var tplNodes = Array.prototype.slice.call(clone.childNodes);
                            var rowNodes = [];
                            var rowCleanups = [];
                            for (var n = 0; n < tplNodes.length; n++) {
                                if (plan.rp[n]) applyPlan(plan.rp[n], tplNodes[n], rowScope, rowCleanups, rowNodes);
                                else rowNodes.push(tplNodes[n]);
                            }
                            row = { n: rowNodes, s: rowScope, r: rowData, c: rowCleanups, o: -1, g: gen };
                            nodePool.set(unique, row);
                            seqIndices[i] = -1;
                            newIndices.push(i);
                        }
                        row.g = gen;
                        row.o = i;
                        newRows[i] = row;
                    }

                    if (nodePool.size > len) {
                        for (var entry of nodePool) {
                            var row = entry[1];
                            if (row.g !== gen) {
                                runCleanups(row.c);
                                var n = row.n.length;
                                while (n--) row.n[n].remove();
                                nodePool.delete(entry[0]);
                            }
                        }
                    }

                    var parent = end.parentNode;
                    var insert = (nodes, ref) => {
                        for (var n = 0; n < nodes.length; n++) parent.insertBefore(nodes[n], ref);
                    };
                    if (parent && len > 0 && (moved || newIndices.length)) {
                        if (moved) {
                            var lis = getLIS(seqIndices);
                            var lisIdx = lis.length - 1;
                            var nextSibling = end;
                            var i = len;
                            while (i--) {
                                var nodes = newRows[i].n;
                                if (seqIndices[i] === -1 || lisIdx < 0 || i !== lis[lisIdx]) {
                                    insert(nodes, nextSibling);
                                    if (nodes[0]) nextSibling = nodes[0];
                                } else {
                                    lisIdx--;
                                    nextSibling = nodes[0] || end;
                                }
                            }
                        } else if (newIndices[0] === len - newIndices.length) {
                            var frag = document.createDocumentFragment();
                            for (var k = 0; k < newIndices.length; k++) {
                                var nodes = newRows[newIndices[k]].n;
                                for (var n = 0; n < nodes.length; n++) frag.appendChild(nodes[n]);
                            }
                            parent.insertBefore(frag, end);
                        } else {
                            var k = newIndices.length;
                            while (k--) {
                                var i = newIndices[k];
                                insert(newRows[i].n, (i + 1 < len && newRows[i + 1].n[0]) || end);
                            }
                        }
                    }

                    if (selCache === undefined) {
                        selCache = (end.parentElement && end.parentElement.closest('select')) || null;
                    }
                    if (selCache && selCache._v !== undefined && selCache.value != selCache._v) {
                        selCache.value = selCache._v == null ? '' : selCache._v;
                    }
                });
                return;
            }

            nodes && nodes.push(el);
            if (plan.cls && !el._n) el._n = plan.cls;
            if (plan.r) for (var i = 0; i < plan.r.length; i++) {
                const refName = plan.r[i];
                state.$refs[refName] = el;
                parentCleanups.push(() => {
                    if (state.$refs[refName] === el) delete state.$refs[refName];
                });
            }
            if (plan.o) for (var hi = 0; hi < plan.o.length; hi++) {
                const hook = plan.o[hi];
                if (hook.t === 'effect') {
                    addEffect(parentCleanups, () => callPath(scope, hook.p, el));
                } else {
                    const result = evalPath(scope, hook.p);
                    if (typeof result.val !== 'function') return;
                    if (hook.t === 'init') {
                        nextTick(() => {
                            var fn = result.val.call(result.ctx, el);
                            if (typeof fn === 'function') parentCleanups.push(fn);
                        });
                    } else {
                        parentCleanups.push(() => result.val.call(result.ctx, el));
                    }
                }
            }
            if (plan.h) {
                el._s = scope;
                el._h = nullObj();
                for (var i = 0; i < plan.h.length; i++) {
                    var handler = plan.h[i];
                    var list = el._h[handler.t] || (el._h[handler.t] = []);
                    if (handler.m) {
                        list.push(handler);
                        if (handler.t === 'input') {
                            addListen('compositionstart');
                            addListen('compositionend');
                        }
                    } else list.unshift(handler);
                    addListen(handler.t);
                }
            }
            if (plan.b) for (var i = 0; i < plan.b.length; i++) {
                const desc = plan.b[i];
                const binding = { t: desc.t, n: desc.n, p: desc.p, g: desc.g, _v: NO_VAL };
                addEffect(parentCleanups, () => runBinding(binding, el, scope));
            }
            if (plan.c) eachChild(el, (child, idx) => {
                if (plan.c[idx]) applyPlan(plan.c[idx], child, scope, parentCleanups);
            });
        };

        applyPlan(compilePlan(rootElement, true), rootElement, state, cleanups);
        if (state.init) state.init();

        var instance = {
            unmount: () => {
                if (state.destroy) state.destroy.call(state);
                runCleanups(cleanups);
                for(var k in listeners) rootElement.removeEventListener(k, handle, !!captureEvents[k]);
                if (state._c) for (var k in state._c) {
                    cleanup(state._c[k].r, true);
                    state._c[k].a = false;
                }
                rootElement._m = null;
            }
        };
        rootElement._m = instance;
        return instance;
    };

    // Deep-copy state without proxies or internal $-/_ keys.
    var raw = (o) => {
        if (!isPlain(o)) return o;
        var target = o._t || o;
        if (Array.isArray(target)) return target.map(raw);
        var result = {};
        for (var i in target) {
            if (has(target, i) && i[0] !== '$' && i[0] !== '_') result[i] = raw(target[i]);
        }
        return result;
    };

    // Public API: register, start, store, raw, mount, unmount.
    return {
        data: (name, ...fns) => {
            cmpReg[name] = fns.length === 1 ? fns[0] : () => {
                var target = {};
                for (var i = 0; i < fns.length; i++) {
                    Object.defineProperties(target, Object.getOwnPropertyDescriptors(fns[i]()));
                }
                return target;
            };
        },
        start: () => {
            var els = document.querySelectorAll('[s-data]');
            for (var i = 0; i < els.length; i++) mount(els[i]);
        },
        store: (name, value) => {
            if (value === undefined) return globalStore[name];
            globalStore[name] = value;
            var store = globalStore[name];
            if (store && typeof store.init === 'function') store.init.call(store);
            return store;
        },
        raw: raw,
        mount: (el) => mount(el),
        unmount: (el) => { if (el && el._m) el._m.unmount(); }
    };
})();

window.spiki = spiki;

if (typeof document !== 'undefined') {
    var init = () => {
        document.dispatchEvent(new CustomEvent('spiki:init'));
        spiki.start();
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
}

})();
