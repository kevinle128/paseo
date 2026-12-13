const keys = new WeakMap<Uint8Array, number>();
let nextKey = 0;

/**
 * A number that is the same for one byte array object and differs for every other one. A viewer
 * mounts under this key, so a new file version, which arrives as a new array, never inherits the
 * error, password prompt or pages of the version before it.
 */
export function bytesKey(bytes: Uint8Array): number {
  let key = keys.get(bytes);
  if (key === undefined) {
    key = ++nextKey;
    keys.set(bytes, key);
  }
  return key;
}
