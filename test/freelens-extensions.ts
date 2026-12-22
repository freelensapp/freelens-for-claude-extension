// Minimal stub of `@freelensapp/extensions` for unit tests.
//
// The published package is a shim that reads `Common`, `Main` and `Renderer`
// off `globalThis.FreelensExtensionApi`, which the Freelens host sets before it
// loads an extension. A Vitest process has no host, so importing the real
// package throws. `vitest.config.ts` aliases the import to this file instead.
// The package ships no mocks of its own to use in its place.
//
// Only the surface the tests exercise is stubbed here, and only at runtime: the
// tests are type-checked against the real declaration of the package. Extend it
// as your tests need more of the host API.
import { observable } from "mobx";
import React from "react";
import { vi } from "vitest";

// Minimal stand-in for the host Monaco editor. The real component pulls in the
// full Monaco runtime; the stub renders the value as a plain <textarea> so that
// components depending on it (e.g. `CodeViewer`) can be rendered in jsdom tests.
function MonacoEditor({ value, onChange }: { value?: string; onChange?: (value: string) => void }) {
  return React.createElement("textarea", {
    readOnly: !onChange,
    value: value ?? "",
    onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => onChange?.(event.target.value),
  });
}

// Minimal stand-in for the host's title of a settings field.
function SubTitle({ title }: { title: string }) {
  return React.createElement("div", null, title);
}

// Minimal stand-in for the host icon: the material name as text, or nothing
// for an SVG icon, with its accessible label.
function Icon({ material, "aria-label": label }: { material?: string; "aria-label"?: string }) {
  return React.createElement("i", { "aria-label": label }, material);
}

// Minimal stand-in for the host progress bar: its value and maximum as data
// attributes.
function LineProgress({ value, max }: { value: number; max?: number }) {
  return React.createElement("div", { "data-line-progress": `${value}/${max ?? 100}` });
}

// Minimal stand-ins for the host dialog, which renders its children only while
// it is open, and for the host button with a label.
function Dialog({ isOpen, children }: { isOpen?: boolean; children?: React.ReactNode }) {
  return isOpen ? React.createElement(React.Fragment, null, children) : null;
}
function Button({ label, disabled, onClick }: { label?: string; disabled?: boolean; onClick?: () => void }) {
  return React.createElement("button", { type: "button", disabled, onClick }, label);
}

// Singletons of the stand-ins below, one per class, as in the host.
// `resetInstance()` drops one between tests.
const instances = new Map<unknown, unknown>();

// Minimal stand-in for the host `Main.Ipc` and `Renderer.Ipc` base classes, a
// singleton per subclass. `handle` and `invoke` are mocks: a test reads the
// handler that main code registered from `handle`, and gives renderer code
// main's answer through `invoke`. By default `invoke` fails, as in the host
// when main has registered no handler.
class Ipc {
  readonly handle = vi.fn<(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => void>();
  readonly invoke = vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>(async (channel) => {
    throw new Error(`No handler registered for '${channel}'`);
  });
  constructor(_extension: unknown) {}
  static createInstance<T>(this: new (extension: unknown) => T, extension: unknown): T {
    const instance = (instances.get(this) as T | undefined) ?? new this(extension);
    instances.set(this, instance);
    return instance;
  }
  static getInstance<T>(this: new (extension: unknown) => T, strict = true): T | undefined {
    const instance = instances.get(this) as T | undefined;
    if (!instance && strict) throw new TypeError(`instance of ${this.name} is not created`);
    return instance;
  }
  static resetInstance(this: unknown): void {
    instances.delete(this);
  }
}

export const Renderer = {
  Catalog: {
    getActiveCluster: vi.fn<() => { id: string } | undefined>(() => undefined),
  },
  Component: {
    Button,
    Dialog,
    Icon,
    LineProgress,
    MonacoEditor,
    NamespaceSelectFilter: () => React.createElement("div", { "data-testid": "namespace-select-filter" }),
    SubTitle,
  },
  K8sApi: {
    namespaceStore: observable({
      allowedNamespaces: [] as string[],
      contextNamespaces: [] as string[],
      areAllSelectedImplicitly: true,
    }),
  },
  Ipc,
};

// Minimal stand-in for the host `ExtensionStore` base class. The real one
// persists to disk: it loads the saved model with `fromStore()` and saves it
// whenever `toJSON()` changes. The stub keeps subclass state in memory so store
// logic (e.g. `ChatSessionStore`) can be unit-tested.

class ExtensionStore<_T> {
  constructor(_params: unknown) {}
  loadExtension(_extension: unknown): void {}
  static createInstance<T>(this: new () => T): T {
    const instance = new this();
    instances.set(this, instance);
    return instance;
  }
  static getInstance<T>(this: new () => T): T {
    return instances.get(this) as T;
  }
  static getInstanceOrCreate<T>(this: new () => T): T {
    return (
      (instances.get(this) as T | undefined) ?? (ExtensionStore.createInstance as (this: new () => T) => T).call(this)
    );
  }
  static resetInstance(this: unknown): void {
    instances.delete(this);
  }
}

export const Common = {
  App: {
    appName: "Freelens",
    version: "2.2.0",
    isMac: false,
    isWindows: false,
    isLinux: true,
    isFlatpak: false,
    isSnap: false,
    issuesTrackerUrl: "https://github.com/freelensapp/freelens/issues",
    getEnabledExtensions: vi.fn<() => string[]>(() => []),
  },
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  Clusters: {
    ClusterConnectionStatus: {
      CONNECTING: "connecting",
      CONNECTED: "connected",
      DISCONNECTED: "disconnected",
      DISCONNECTING: "disconnecting",
    },
  },
  Store: {
    ExtensionStore,
  },
  Util: {
    // The host's formatting: binary units, one decimal, "N/A" for no bytes.
    bytesToUnits: (bytes: number): string => {
      if (bytes <= 0 || !Number.isFinite(bytes)) return "N/A";
      const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];
      const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
      return `${(bytes / 1024 ** index).toFixed(1)}${units[index]}`;
    },
  },
};

export const Main = {
  Ipc,
  Catalog: {
    getClusterById: vi.fn<(id: string) => unknown>(() => undefined),
  },
  K8sApi: {
    KubeJsonApi: {
      forCluster: vi.fn<(clusterId: string) => unknown>(),
    },
  },
  Shell: {
    getKubectlPath: vi.fn<(clusterId: string, options?: unknown) => Promise<string>>(),
    getHelmPath: vi.fn<(clusterId: string) => Promise<string>>(),
    getEnvironment: vi.fn<(clusterId: string, options?: unknown) => Promise<Record<string, string>>>(),
  },
};
