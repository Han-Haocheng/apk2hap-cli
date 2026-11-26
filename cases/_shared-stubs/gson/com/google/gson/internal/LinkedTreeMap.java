package com.google.gson.internal;

import java.util.AbstractMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * apk2hap 共享 stub：LinkedTreeMap。
 * 支持：插入序的 Map（get/put/remove/entrySet/keySet/size），供 JsonObject 与 Object 反序列化使用。
 * 不支持：真实 LinkedTreeMap 的树节点实现、自然序模式（null comparator 之外的排序）。
 */
public final class LinkedTreeMap<K, V> extends AbstractMap<K, V> {

    private final LinkedHashMap<K, V> delegate = new LinkedHashMap<K, V>();

    @Override
    public V put(K key, V value) {
        return delegate.put(key, value);
    }

    @Override
    public V get(Object key) {
        return delegate.get(key);
    }

    @Override
    public boolean containsKey(Object key) {
        return delegate.containsKey(key);
    }

    @Override
    public V remove(Object key) {
        return delegate.remove(key);
    }

    @Override
    public int size() {
        return delegate.size();
    }

    @Override
    public void clear() {
        delegate.clear();
    }

    @Override
    public Set<Map.Entry<K, V>> entrySet() {
        return delegate.entrySet();
    }

    @Override
    public boolean equals(Object other) {
        return delegate.equals(other instanceof LinkedTreeMap ? ((LinkedTreeMap<?, ?>) other).delegate : other);
    }

    @Override
    public int hashCode() {
        return delegate.hashCode();
    }

    @Override
    public String toString() {
        return delegate.toString();
    }
}
