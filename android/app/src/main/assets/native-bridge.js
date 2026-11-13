(() => {
  if (location.origin !== 'https://wiseliang.cloud' || !location.pathname.startsWith('/staff-finder/')) return;
  if (window.__staffNativeBridge) return;
  const state = { port: null, chooser: { directory: false }, blobs: new Map() };
  window.__staffNativeBridge = state;
  // Compatible with independently deployed server versions that do not expose
  // the Vue back hook. Read current DOM each time; never replace a server hook.
  if (typeof window.__staffFinderAndroidBack !== 'function') {
    window.__staffFinderAndroidBack = () => {
      const navigation = Array.from(document.querySelectorAll('.sidebar nav button'));
      if (navigation.some(button => button.disabled)) return true;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs.length) { const close = dialogs[dialogs.length - 1].querySelector('button.close'); if (close && !close.disabled) close.click(); return true; }
      const backToPeople = Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '返回人员列表');
      if (backToPeople && !backToPeople.disabled) { backToPeople.click(); return true; }
      const selected = navigation.find(button => button.classList.contains('selected'));
      const search = navigation.find(button => button.textContent.includes('拍照识人'));
      if (selected && search && selected !== search) { search.click(); return true; }
      return false;
    };
  }
  document.documentElement.classList.add('staff-android');
  // Older WebViews cannot return directory paths. A normal multi-file input plus
  // the native SAF tree picker supplies scoped image URIs without reading them all into JS.
  const patchFolders = () => {
    document.querySelectorAll('.topline,.login-layout .brand').forEach(element => { element.style.display = 'none'; });
    document.querySelectorAll('input[type=file][webkitdirectory]').forEach(input => {
    input.dataset.staffNativeDirectory = 'true'; input.removeAttribute('webkitdirectory'); input.multiple = true;
    });
  };
  patchFolders(); new MutationObserver(patchFolders).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('click', event => {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.type === 'file') state.chooser = {
      directory: input.dataset.staffNativeDirectory === 'true', accept: input.accept,
      capture: input.hasAttribute('capture'), multiple: input.multiple
    };
  }, true);
  addEventListener('message', event => {
    if (event.data !== 'staff-finder-port-v1' || !event.ports || event.ports.length !== 1) return;
    if (state.port) state.port.close(); state.port = event.ports[0]; state.port.start();
  });
  const originalCreate = URL.createObjectURL.bind(URL), originalRevoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = value => {
    const url = originalCreate(value);
    if (value instanceof Blob && !value.type.startsWith('image/')) state.blobs.set(url, value);
    return url;
  };
  URL.revokeObjectURL = url => { state.blobs.delete(url); originalRevoke(url); };
  state.download = (url, filename) => {
    const blob = state.blobs.get(url);
    if (!state.port || !blob) { alert('文件保存通道尚未准备好，请稍后重试'); return; }
    if (blob.size > 10 * 1024 * 1024) { alert('文件超过10MB，请分批导出'); return; }
    const reader = new FileReader();
    reader.onerror = () => alert('文件读取失败，请重新导出');
    reader.onload = () => state.port.postMessage(JSON.stringify({ type: 'download', name: filename, data: String(reader.result).split(',')[1] }));
    reader.readAsDataURL(blob);
  };
  const originalClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.href.startsWith('blob:') && this.download) { state.download(this.href, this.download); return; }
    return originalClick.call(this);
  };
})();
