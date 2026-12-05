/**
 * SPIKI - Lightweight Binding Framework
 */

(function () {
"use strict";

var spiki = (() => {
    // -------------------------------------------------------------------------
    // 1. STATE & UTILS
    // -------------------------------------------------------------------------
    var cmpReg = Object.create(null);
    var scheduler = [];
    var isFlushing = false;
    var activeEffect = null;
    var pauseTracking = false;
    var globalStore;
    var resolved = Promise.resolve();

    var captureEvents = {
        blur: 1,
        focus: 1, 
        scroll: 1, 
        load: 1,
        error: 1,
        mouseenter: 1,
        mouseleave: 1,
        toggle: 1
    };

    var nextTick = (fn) => {
        if (!fn._q) {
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
        }
    };

    var evalPath = (scope, path) => {
        var ctx = scope;
        var val;
        if (typeof path === 'string') {
            val = scope ? scope[path] : undefined;
        } else {
            var i = 0, len = path.length;
            while (i < len - 1 && ctx) {
                ctx = ctx[path[i++]];
            }
            val = ctx ? ctx[path[len - 1]] : undefined;
        }
        if (val === undefined) {
            var displayPath = Array.isArray(path) ? path.join('.') : path;
            console.warn('[spikijs] Property undefined: ' + displayPath);
        }
        return { ctx: ctx, val: val };
    };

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

    // -------------------------------------------------------------------------
    // 2. REACTIVITY
    // -------------------------------------------------------------------------
    var arrMethods = ['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse'];
    var arrInst = {};
    
    arrMethods.forEach(method => {
        arrInst[method] = function(...args) {
            pauseTracking = true;
            try { return Array.prototype[method].apply(this, args); } 
            finally { pauseTracking = false; trigger(this, 'length'); }
        };
    });

    var track = (target, key) => {
        if (activeEffect) {
            var deps = target._d || (Object.defineProperty(target, '_d', { 
                value: Object.create(null), writable: true 
            }), target._d);
            var list = deps[key] || (deps[key] = []);
            if (list.indexOf(activeEffect) === -1) {
                list.push(activeEffect);
                activeEffect.deps.push(list);
            }
        }
    };

    var trigger = (target, key) => {
        if (!pauseTracking && target._d && target._d[key]) {
            var effects = target._d[key].slice();
            var i = 0, len = effects.length;
            for (; i < len; i++) {
                var effect = effects[i];
                effect.sched ? effect.sched(effect) : effect();
            }
        }
    };

    var cleanup = (runner) => {
        var i = runner.deps.length;
        while (i--) {
            var list = runner.deps[i];
            var idx = list.indexOf(runner);
            if (idx !== -1) { 
                list[idx] = list[list.length - 1]; 
                list.pop(); 
            }
        }
        runner.deps = [];
    };

    var effect = (fn, sched) => {
        var runner = () => {
            cleanup(runner);
            var prev = activeEffect;
            activeEffect = runner;
            try { fn(); } finally { activeEffect = prev; }
        };
        runner.deps = [];
        runner.sched = sched;
        runner();
        return () => cleanup(runner);
    };

    var isPlain = (o) => !!o && typeof o === 'object' && (!o.constructor || o.constructor === Object || Array.isArray(o));

    var makeReactive = (obj) => {
        if (!isPlain(obj) || obj._y) return obj;
        if (Object.prototype.hasOwnProperty.call(obj, '_p')) return obj._p;

        var proxy = new Proxy(obj, {
            get: (target, key, receiver) => {
                if (key === '_y') return receiver === target._p;
                if (key === '_t') return target;
                if (key === '_d') return target._d;
                if (key === '_i') return target._i;
                if (key === '_c') return target._c;

                if (Array.isArray(target) && arrInst.hasOwnProperty(key)) return arrInst[key];
                var desc = Object.getOwnPropertyDescriptor(target, key);
                if (desc && desc.get) {
                    var c = target._c = target._c || {};
                    var comp = c[key];
                    if (!comp) {
                        var r = () => {
                            cleanup(r);
                            var prev = activeEffect;
                            activeEffect = r;
                            try {
                                comp.v = desc.get.call(receiver);
                                comp.d = false;
                            } finally {
                                activeEffect = prev;
                            }
                        };
                        r.deps = [];
                        r.sched = () => {
                            if (!comp.d) {
                                comp.d = true;
                                trigger(target, key);
                            }
                        };
                        comp = c[key] = { d: true, r: r };
                    }
                    if (comp.d) comp.r();
                    track(target, key);
                    return isPlain(comp.v) ? makeReactive(comp.v) : comp.v;
                }
                if (Object.prototype.hasOwnProperty.call(target, key)) {
                    track(target, key);
                }
                var res = Reflect.get(target, key, receiver);
                return isPlain(res) ? makeReactive(res) : res;
            },
            set: (target, key, val, receiver) => {
                var old = target[key];
                var isArr = Array.isArray(target);
                var hadKey = isArr ? Number(key) < target.length : Object.prototype.hasOwnProperty.call(target, key);
                
                if (target._i && !hadKey) {
                    var proto = Object.getPrototypeOf(target);
                    while (proto && proto !== Object.prototype) {
                        var rawProto = proto._t || proto;
                        if (Object.prototype.hasOwnProperty.call(rawProto, key)) {
                            proto[key] = val;
                            return true;
                        }
                        proto = Object.getPrototypeOf(rawProto);
                    }
                }

                var res = Reflect.set(target, key, val, receiver);
                if (!pauseTracking && res) {
                    if (!hadKey || val !== old || (val && typeof val === 'object')) {
                        trigger(target, key);
                        if (isArr) trigger(target, 'length');
                        else if (!hadKey) trigger(target, '_k');
                    }
                }
                return res;
            },
            deleteProperty: (target, key) => {
                var hadKey = Object.prototype.hasOwnProperty.call(target, key);
                var res = Reflect.deleteProperty(target, key);
                if (res && hadKey) {
                    trigger(target, key);
                    if (Array.isArray(target)) trigger(target, 'length');
                    else trigger(target, '_k');
                }
                return res;
            },
            ownKeys: (target) => {
                track(target, '_k');
                return Reflect.ownKeys(target);
            }
        });
        
        Object.defineProperty(obj, '_p', { value: proxy });
        return proxy;
    };

    globalStore = makeReactive({});

    // -------------------------------------------------------------------------
    // 3. DOM & COMPONENT ENGINE
    // -------------------------------------------------------------------------
    var domOps = Object.create(null);
    domOps.text = (el, val) => { 
        val = val == null ? '' : val;
        if (el.textContent !== String(val)) el.textContent = val;
    };
    domOps.html = (el, val) => { 
        if (el.innerHTML != val) el.innerHTML = val == null ? '' : val; 
    };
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
        else {
            var str = val === true ? '' : String(val);
            if (el.getAttribute(name) !== str) el.setAttribute(name, str);
        }
    };
    domOps.class = (el, val) => {
        var base = el._n || '';
        var obj = Object.create(null);
        base.split(/\s+/).forEach(c => c && (obj[c] = 1));

        if (typeof val === 'string') {
            val.split(/\s+/).forEach(c => c && (obj[c] = 1));
        } else if (val) {
            for (var k in val) val[k] ? (obj[k] = 1) : delete obj[k];
        }        
        var res = Object.keys(obj).join(' ');
        if ((el.getAttribute('class') || '') !== res) el.setAttribute('class', res);
    };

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
        var listeners = Object.create(null);

        var handle = (event) => {
            var target = event.target;
            if (event.type === 'input' && target._c) return;
            var limit = rootElement.parentNode;
            var type = event.type; 
        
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
        
                        if (handler.model) {
                            var val = target.type === 'checkbox' ? target.checked : target.value;
                            if (target.type === 'number' || target.type === 'range') {
                                val = val === '' ? '' : +val;
                            }
                            if (typeof path === 'string') {
                                if (scope) scope[path] = val;
                            } else {
                                var ctx = scope;
                                var k = 0, kLen = path.length - 1;
                                while (k < kLen && ctx) ctx = ctx[path[k++]];
                                if (ctx) ctx[path[kLen]] = val;
                            }
                        } else {
                            var result = evalPath(scope, path);
                            if (typeof result.val === 'function') {
                                Object.defineProperty(event, 'currentTarget', {
                                    configurable: true,
                                    value: target
                                });
                                result.val.call(result.ctx, event);
                            }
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

        var walk = (el, scope, parentCleanups) => {
            if (el.nodeType !== 1 || el.hasAttribute('s-ignore')) return;

            if (el !== rootElement && el.hasAttribute('s-data')) {
                var component = mount(el, scope);
                if (component) parentCleanups.push(component.unmount);
                return;
            }

            var directiveIf = el.getAttribute('s-if');
            var directiveFor = !directiveIf && el.tagName === 'TEMPLATE' && el.getAttribute('s-for');
            var bindings = [];

            if (el.hasAttribute('class') && !el._n) el._n = el.getAttribute('class');

            if (directiveIf) {
                var end = document.createTextNode('');
                var active = null;
                var cBranch = [];
                el.replaceWith(end);
                var negate = directiveIf[0] === '!';
                var path = negate ? directiveIf.slice(1) : directiveIf;
                var p = path.indexOf('.') === -1 ? path : path.split('.');
                
                parentCleanups.push(() => { var i = cBranch.length; while (i--) cBranch[i](); });
                
                return parentCleanups.push(effect(() => {
                    var show = evalPath(scope, p).val;
                    if (negate) show = !show;
                    if (show) {
                        if (!active) {
                            active = el.cloneNode(true); 
                            active.removeAttribute('s-if');
                            walk(active, scope, cBranch);
                            end.parentNode.insertBefore(active, end);
                        }
                    } else if (active) {
                        var i = cBranch.length; while (i--) cBranch[i](); cBranch = []; active.remove(); active = null;
                    }
                }, nextTick));
            }

            if (directiveFor) {
                var inIdx = directiveFor.indexOf(' in ');
                if (inIdx !== -1) {
                    var leftSide = directiveFor.slice(0, inIdx).trim();
                    var listKey = directiveFor.slice(inIdx + 4).trim();
                    var leftParts = leftSide.replace(/[()]/g, '').split(',');
                    var alias = leftParts[0].trim();
                    var idxAlias = leftParts[1] ? leftParts[1].trim() : null;
                    var listPath = listKey.indexOf('.') === -1 ? listKey : listKey.split('.');
                    var keyAttr = el.getAttribute('s-key');
                    var keyPath = keyAttr ? (keyAttr.indexOf('.') === -1 ? keyAttr : keyAttr.split('.')) : null;

                    var end = document.createTextNode('');
                    var nodePool = Object.create(null);
                    el.replaceWith(end);

                    parentCleanups.push(() => { 
                        for (var k in nodePool) nodePool[k].cleanups.forEach(c => c()); 
                    });

                    return parentCleanups.push(effect(() => {
                        var list = evalPath(scope, listPath).val || [];
                        if (typeof list === 'number') {
                            list = Array.from({ length: Math.max(0, Math.floor(list)) }, (_, i) => i + 1);
                        }
                        if (Array.isArray(list)) track(list, 'length');

                        var isArr = Array.isArray(list);
                        var keys = isArr ? list : Object.keys(list);
                        var len = isArr ? list.length : keys.length;

                        var usedKeys = Object.create(null);
                        var newRows = new Array(len);
                        var seqIndices = new Array(len);
                        var moved = false, maxOldIdx = 0;

                        // 1. Reuse/create rows & detect index movement
                        for (var i = 0; i < len; i++) {
                            var key = isArr ? i : keys[i];
                            var item = list[key];
                            var unique = (keyPath ? evalPath(item, keyPath).val : null) ?? key;
                            if (usedKeys[unique]) unique += '_' + i;
                            usedKeys[unique] = true;

                            var row = nodePool[unique];
                            if (row) {
                                row.scope[alias] = item;
                                if (idxAlias) row.scope[idxAlias] = key;
                                seqIndices[i] = row.oldIdx;
                                row.oldIdx < maxOldIdx ? (moved = true) : (maxOldIdx = row.oldIdx);
                            } else {
                                var clone = el.content.cloneNode(true);
                                var rowData = Object.create(scope);
                                Object.defineProperty(rowData, '_i', { value: true });
                                rowData[alias] = item; if (idxAlias) rowData[idxAlias] = key;
                                var rowScope = makeReactive(rowData);
                                var rowNodes = Array.prototype.slice.call(clone.childNodes);
                                var rowCleanups = [];
                                for (var n = 0; n < rowNodes.length; n++) walk(rowNodes[n], rowScope, rowCleanups);
                                nodePool[unique] = row = { nodes: rowNodes, scope: rowScope, cleanups: rowCleanups, oldIdx: -1 };
                                seqIndices[i] = -1;
                            }
                            row.oldIdx = i;
                            newRows[i] = row;
                        }

                        // 2. Cleanup obsolete nodes
                        for (var k in nodePool) {
                            if (!usedKeys[k]) {
                                nodePool[k].cleanups.forEach(c => c());
                                nodePool[k].nodes.forEach(n => n.remove());
                                delete nodePool[k];
                            }
                        }

                        // 3. Move/insert DOM nodes via LIS backwards
                        var parent = end.parentNode;
                        if (parent && len > 0) {
                            var lis = moved ? getLIS(seqIndices) : [];
                            var lisIdx = lis.length - 1;
                            var nextSibling = end;

                            for (var i = len - 1; i >= 0; i--) {
                                var row = newRows[i];
                                var nodes = row.nodes;
                                var isNew = seqIndices[i] === -1;

                                if (isNew || (moved && (lisIdx < 0 || i !== lis[lisIdx]))) {
                                    for (var n = nodes.length - 1; n >= 0; n--) {
                                        parent.insertBefore(nodes[n], nextSibling);
                                        nextSibling = nodes[n];
                                    }
                                } else {
                                    if (moved) lisIdx--;
                                    nextSibling = nodes[0];
                                }
                            }
                        }

                        var sel = end.parentElement && end.parentElement.closest('select');
                        if (sel && sel._v !== undefined && sel.value != sel._v) sel.value = sel._v == null ? '' : sel._v;
                    }, nextTick));
                }
            }

            if (el.hasAttributes()) {
                var attrs = el.attributes;
                var i = attrs.length;
                while (i--) {
                    var attr = attrs[i];
                    var attrName = attr.name;
                    var attrValue = attr.value;
                    
                    if (attrName.charCodeAt(0) === 58) { 
                        var realName = attrName.slice(1);
                        var neg = attrValue.charCodeAt(0) === 33; 
                        var rawPath = neg ? attrValue.slice(1) : attrValue;
                        var p = rawPath.indexOf('.') === -1 ? rawPath : rawPath.split('.');
                        bindings.push({ type: 'attr', name: realName, path: p, neg: neg });
                    } 
                    else if (attrName.charCodeAt(0) === 115 && attrName.charCodeAt(1) === 45) {
                        let type = attrName.slice(2);
                        let p = attrValue.indexOf('.') === -1 ? attrValue : attrValue.split('.');

                        if (type === 'init' || type === 'destroy') {
                            ((type, path) => {
                                var result = evalPath(scope, path);
                                if (typeof result.val === 'function') {
                                    if (type === 'init') {
                                        nextTick(() => {
                                            var cleanupFn = result.val.call(result.ctx, el);
                                            if (typeof cleanupFn === 'function') parentCleanups.push(cleanupFn);
                                        });
                                    }
                                    else parentCleanups.push(() => result.val.call(result.ctx, el));
                                }
                            })(type, p);
                        }
                        else if (type === 'effect') {
                            parentCleanups.push(effect(() => {
                                var res = evalPath(scope, p);
                                if (typeof res.val === 'function') res.val.call(res.ctx, el);
                            }, nextTick));
                        }
                        else if (type === 'model') {
                             bindings.push({ type: 'value', path: p });
                             el._s = scope; el._h = el._h || {};
                             var evt = (el.type === 'checkbox' || el.type === 'radio' || el.tagName==='SELECT') ? 'change' : 'input';
                             
                             if (evt === 'input') {
                                 el.addEventListener('compositionstart', () => el._c = true);
                                 el.addEventListener('compositionend', () => { 
                                     el._c = false; 
                                     el.dispatchEvent(new Event('input', { bubbles: true })); 
                                 });
                             }

                             (el._h[evt] = el._h[evt] || []).push({ model: true, p: p });
                             addListen(evt);
                        } else if (type === 'ref') {
                            state.$refs[attrValue] = el;
                        } else if (domOps[type]) {
                            bindings.push({ type: type, path: p });
                        } else {
                            el._s = scope; el._h = el._h || {};
                             (el._h[type] = el._h[type] || []).unshift({ p: p });
                            addListen(type);
                        }
                    }
                }
            }

            if (bindings.length) {
                parentCleanups.push(effect(() => {
                    var i = bindings.length;
                    while (i--) {
                        var binding = bindings[i];
                        var result = evalPath(scope, binding.path);
                        var val = (typeof result.val === 'function') ? result.val.call(result.ctx, el) : result.val;
                        
                        if (binding.type === 'attr') {
                            if (binding.neg) val = !val;
                            if (binding.name === 'class') domOps.class(el, val);
                            else domOps.attr(el, val, binding.name);
                        } else {
                            domOps[binding.type](el, val);
                        }
                    }
                }, nextTick));
            }

            var child = el.firstChild;
            while (child) { 
                var nextSibling = child.nextSibling; 
                walk(child, scope, parentCleanups); 
                child = nextSibling; 
            }
        };

        walk(rootElement, state, cleanups);
        if (state.init) state.init();

        var instance = {
            unmount: () => {
                if (state.destroy) state.destroy.call(state);
                var i = cleanups.length; while (i--) cleanups[i]();
                for(var k in listeners) rootElement.removeEventListener(k, handle, !!captureEvents[k]);
                if (state._c) for (var k in state._c) cleanup(state._c[k].r);
                rootElement._m = null;
            }
        };
        rootElement._m = instance;
        return instance;
    };

    var raw = (o) => {
        if (!isPlain(o)) return o;
        var target = o._t || o;
        if (Array.isArray(target)) return target.map(e => raw(e));
        var result = {};
        for (var i in target) {
            if (Object.prototype.hasOwnProperty.call(target, i) && i.charCodeAt(0) !== 36 && i.charCodeAt(0) !== 95) {
                result[i] = raw(target[i]);
            }
        }
        return result;
    };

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
            if (value === undefined) {
                return globalStore[name];
            }
            globalStore[name] = value;
            var store = globalStore[name];
            if (store && typeof store.init === 'function') {
                store.init.call(store);
            }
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
