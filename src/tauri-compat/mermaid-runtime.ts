// Mermaid's parser uses Object.groupBy even in the build targeted at Safari 13.
// WebKitGTK 2.38.6 cannot supply it. Load this only with the diagram renderer.
if (typeof Object.groupBy !== "function") {
  Object.defineProperty(Object, "groupBy", {
    configurable: true,
    writable: true,
    value<T, K extends PropertyKey>(
      items: Iterable<T>,
      keyFor: (item: T, index: number) => K
    ): Partial<Record<K, T[]>> {
      if (typeof keyFor !== "function") throw new TypeError("Expected a grouping function");
      const groups: Partial<Record<K, T[]>> = Object.create(null);
      let index = 0;
      for (const item of items) {
        const key = keyFor(item, index++);
        (groups[key] ??= []).push(item);
      }
      return groups;
    },
  });
}

export {};
