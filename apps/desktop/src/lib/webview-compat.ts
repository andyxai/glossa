const platformCrypto = globalThis.crypto

if (typeof Blob.prototype.arrayBuffer !== 'function') {
  Object.defineProperty(Blob.prototype, 'arrayBuffer', {
    configurable: true,
    writable: true,
    value(this: Blob) {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as ArrayBuffer)
        reader.onerror = () => reject(reader.error)
        reader.readAsArrayBuffer(this)
      })
    },
  })
}

if (typeof Blob.prototype.text !== 'function') {
  Object.defineProperty(Blob.prototype, 'text', {
    configurable: true,
    writable: true,
    async value(this: Blob) {
      return new TextDecoder().decode(await this.arrayBuffer())
    },
  })
}

if (typeof Object.hasOwn !== 'function') {
  Object.defineProperty(Object, 'hasOwn', {
    configurable: true,
    writable: true,
    value: (object: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(object, key),
  })
}

function replaceChildren(this: Element | DocumentFragment, ...children: (Node | string)[]) {
  const replacement = (this.ownerDocument ?? document).createDocumentFragment()
  replacement.append(...children)
  this.textContent = ''
  this.appendChild(replacement)
}

for (const parent of [Element.prototype, DocumentFragment.prototype]) {
  if (typeof parent.replaceChildren !== 'function') {
    Object.defineProperty(parent, 'replaceChildren', {
      configurable: true,
      writable: true,
      value: replaceChildren,
    })
  }
}

// Some system WebViews provide secure random bytes without the UUID helper.
if (platformCrypto?.getRandomValues && typeof platformCrypto.randomUUID !== 'function') {
  Object.defineProperty(platformCrypto, 'randomUUID', {
    configurable: true,
    writable: true,
    value: () => {
      const bytes = platformCrypto.getRandomValues(new Uint8Array(16))
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    },
  })
}
