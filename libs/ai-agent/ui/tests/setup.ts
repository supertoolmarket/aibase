// 修复 happy-dom 环境 Node.prototype.nodeName getter 空字符串缺陷，确保 DOMPurify 正常工作
if (typeof window !== 'undefined') {
  if (!(window as any).alert) {
    (window as any).alert = () => {};
  }
  if (window.Node && window.Node.prototype) {
    const origDesc = Object.getOwnPropertyDescriptor(window.Node.prototype, 'nodeName');
    if (origDesc && origDesc.get) {
      Object.defineProperty(window.Node.prototype, 'nodeName', {
        get() {
          return (
            (this as any).tagName ||
            (this.nodeType === 3
              ? '#text'
              : this.nodeType === 8
              ? '#comment'
              : origDesc.get?.call(this) || '')
          );
        },
        configurable: true,
      });
    }
  }
}
