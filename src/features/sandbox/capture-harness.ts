/**
 * 沙箱内注入的采集 harness。
 *
 * 职责：在工件文档内部完成「快照 + 光栅化」，把结果以 Blob 回传宿主。
 * 之所以放在 iframe 里执行，是因为：
 * 1. 需要读取工件文档的真实布局、滚动位置与表单状态；
 * 2. 需要把 canvas / video 的当前帧转成位图替换进克隆体；
 * 3. 光栅化使用 `foreignObject`，只在文档自身坐标系里才有正确的内外尺寸。
 *
 * 保真前提：进入沙箱的 HTML 已由 DocumentInliner 完成自包含化，
 * 否则 SVG secure static mode 会拒绝一切外链（字体 / 图片 / CSS）。
 */
export const CAPTURE_HARNESS_SCRIPT = `
<script id="__curio_harness__">
(function() {
  // WebGL 图元保全：劫持绘图上下文，强制开启 preserveDrawingBuffer，
  // 保证截图时能从后备缓冲中读到当前帧而不是已清空的黑色画布。
  var origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(type, attribs) {
    if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
      attribs = Object.assign({}, attribs, { preserveDrawingBuffer: true });
    }
    return origGetContext.call(this, type, attribs);
  };

  function notifyReady() {
    window.parent.postMessage({ type: 'CURIO_STAGE_READY' }, '*');
  }

  if (document.readyState === 'complete') {
    requestAnimationFrame(notifyReady);
  } else {
    window.addEventListener('load', function() {
      requestAnimationFrame(notifyReady);
    });
  }

  var MAX_EDGE = 2560;

  function px(value) {
    return Math.round(value * 100) / 100;
  }

  // 以「一个浏览器标签页」为基准：文档没写背景时给白底，而不是透明
  function resolveBaseColor() {
    function pick(el) {
      if (!el) return null;
      var color = getComputedStyle(el).backgroundColor;
      if (!color) return null;
      if (color === 'transparent' || color === 'rgba(0, 0, 0, 0)') return null;
      return color;
    }
    return pick(document.documentElement) || pick(document.body) || '#ffffff';
  }

  // 沙箱是不透明源，blob: URL 作为图像加载会污染画布（toBlob 抛 SecurityError）；
  // data: URL 不会。因此这里用 Base64 承载 SVG，而不是对象 URL。
  function toBase64DataUrl(text, mime) {
    var bytes = new TextEncoder().encode(text);
    var binary = '';
    var chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return 'data:' + mime + ';base64,' + btoa(binary);
  }

  function loadImage(url) {
    return new Promise(function(resolve, reject) {
      var img = new Image();
      img.onload = function() { resolve(img); };
      img.onerror = function() { reject(new Error('视口 DOM 光栅化失败')); };
      img.src = url;
    });
  }

  // 替换节点必须继承原节点的 display / vertical-align，否则 inline 元素会掉行
  function bitmapToImage(bitmapUrl, source, rect) {
    var img = new Image();
    img.src = bitmapUrl;
    var computed = getComputedStyle(source);
    if (source.style && source.style.cssText) img.style.cssText = source.style.cssText;
    img.style.width = px(rect.width) + 'px';
    img.style.height = px(rect.height) + 'px';
    img.style.display = computed.display;
    img.style.verticalAlign = computed.verticalAlign;
    return img;
  }

  // canvas 的关键尺寸是 CSS 盒，不是后备缓冲像素（Retina 下两者相差 dpr 倍）
  function replaceCanvases(cloneDoc) {
    var origCanvases = document.querySelectorAll('canvas');
    var cloneCanvases = cloneDoc.querySelectorAll('canvas');
    var count = Math.min(origCanvases.length, cloneCanvases.length);
    for (var i = 0; i < count; i++) {
      var source = origCanvases[i];
      var target = cloneCanvases[i];
      var rect = source.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      try {
        var img = bitmapToImage(source.toDataURL('image/png'), source, rect);
        if (source.className) img.className = source.className;
        if (target.parentNode) target.parentNode.replaceChild(img, target);
      } catch (err) {
        // 跨域纹理污染画布时读不到像素，保留原节点，避免整次采集失败
        console.warn('canvas 位图替换失败:', err);
      }
    }
  }

  // video 只能取当前帧；跨域视频会污染画布，此时保留原节点（渲染为空框）
  function replaceVideos(cloneDoc) {
    var origVideos = document.querySelectorAll('video');
    var cloneVideos = cloneDoc.querySelectorAll('video');
    var count = Math.min(origVideos.length, cloneVideos.length);
    for (var i = 0; i < count; i++) {
      var video = origVideos[i];
      var target = cloneVideos[i];
      if (!video.videoWidth || !video.videoHeight) continue;
      var rect = video.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      try {
        var offscreen = document.createElement('canvas');
        offscreen.width = video.videoWidth;
        offscreen.height = video.videoHeight;
        var ctx = offscreen.getContext('2d');
        if (!ctx) continue;
        ctx.drawImage(video, 0, 0, offscreen.width, offscreen.height);
        var img = bitmapToImage(offscreen.toDataURL('image/png'), video, rect);
        if (video.className) img.className = video.className;
        if (target.parentNode) target.parentNode.replaceChild(img, target);
      } catch (err) {
        console.warn('video 帧替换失败:', err);
      }
    }
  }

  // 克隆只带 attribute，用户输入 / 勾选状态必须显式搬运
  function syncFormState(cloneDoc) {
    var orig = document.querySelectorAll('input, textarea, select');
    var clone = cloneDoc.querySelectorAll('input, textarea, select');
    var count = Math.min(orig.length, clone.length);
    for (var i = 0; i < count; i++) {
      var source = orig[i];
      var target = clone[i];
      if (source.tagName === 'TEXTAREA') {
        target.textContent = source.value;
        continue;
      }
      if (source.tagName === 'SELECT') {
        var optionCount = Math.min(source.options.length, target.options.length);
        for (var j = 0; j < optionCount; j++) {
          if (source.options[j].selected) target.options[j].setAttribute('selected', 'selected');
          else target.options[j].removeAttribute('selected');
        }
        continue;
      }
      if (source.type === 'checkbox' || source.type === 'radio') {
        if (source.checked) target.setAttribute('checked', 'checked');
        else target.removeAttribute('checked');
        continue;
      }
      target.setAttribute('value', source.value);
    }
  }

  // 滚动位置不参与序列化，用 translate 还原（translate 不影响布局，且与 transform 叠加）
  function syncScroll(cloneDoc) {
    var scrollX = window.scrollX || 0;
    var scrollY = window.scrollY || 0;
    if (scrollX || scrollY) {
      cloneDoc.style.translate = (-scrollX) + 'px ' + (-scrollY) + 'px';
    }

    // 注意：Document.querySelectorAll('*') 含 <html>，而 cloneDoc.querySelectorAll('*')
    // 不含克隆根自身，直接用会整体错位一个节点。
    var origNodes = document.documentElement.querySelectorAll('*');
    var cloneNodes = cloneDoc.querySelectorAll('*');
    var count = Math.min(origNodes.length, cloneNodes.length);
    for (var i = 0; i < count; i++) {
      var source = origNodes[i];
      var target = cloneNodes[i];
      if (!source.scrollTop && !source.scrollLeft) continue;
      var style = getComputedStyle(source);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      target.style.overflow = 'hidden';
      for (var k = 0; k < target.children.length; k++) {
        target.children[k].style.translate =
          (-source.scrollLeft) + 'px ' + (-source.scrollTop) + 'px';
      }
    }
  }

  function buildClone() {
    var cloneDoc = document.documentElement.cloneNode(true);

    // 顺序敏感：三个同步步骤都靠 DOM 顺序一一对应，脚本必须在它们之后移除
    syncFormState(cloneDoc);
    syncScroll(cloneDoc);
    replaceCanvases(cloneDoc);
    replaceVideos(cloneDoc);

    var scripts = cloneDoc.querySelectorAll('script');
    for (var i = 0; i < scripts.length; i++) {
      if (scripts[i].parentNode) scripts[i].parentNode.removeChild(scripts[i]);
    }
    return cloneDoc;
  }

  function buildSvg(cloneDoc, width, height) {
    var serialized = new XMLSerializer().serializeToString(cloneDoc);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '"' +
      ' viewBox="0 0 ' + width + ' ' + height + '">' +
      '<foreignObject width="100%" height="100%">' +
      '<div xmlns="http://www.w3.org/1999/xhtml" style="width:' + width + 'px;height:' + height +
      'px;overflow:hidden;">' + serialized + '</div>' +
      '</foreignObject></svg>';
  }

  // 字体未就绪就快照，会静默退化成回退字体：整页文字形状都不对
  function waitForFonts() {
    if (!document.fonts || !document.fonts.ready) return Promise.resolve();
    return Promise.race([
      document.fonts.ready.catch(function() {}),
      new Promise(function(resolve) { setTimeout(resolve, 3000); }),
    ]);
  }

  async function rasterize() {
    await waitForFonts();
    var width = window.innerWidth || 800;
    var height = window.innerHeight || 600;
    var baseColor = resolveBaseColor();

    var cloneDoc = buildClone();
    var svg = buildSvg(cloneDoc, width, height);

    var image = await loadImage(toBase64DataUrl(svg, 'image/svg+xml'));

    // 以 2x 光栅化保清晰度，长边超过 MAX_EDGE 时整体降采样
    var scale = Math.min(window.devicePixelRatio || 1, 2);
    var longEdge = Math.max(width, height) * scale;
    if (longEdge > MAX_EDGE) scale = scale * (MAX_EDGE / longEdge);

    var outWidth = Math.max(1, Math.round(width * scale));
    var outHeight = Math.max(1, Math.round(height * scale));

    var canvas = document.createElement('canvas');
    canvas.width = outWidth;
    canvas.height = outHeight;
    var ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建离屏光栅化画布');

    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, outWidth, outHeight);
    ctx.drawImage(image, 0, 0, outWidth, outHeight);

    var blob = await new Promise(function(resolve) {
      canvas.toBlob(resolve, 'image/webp', 0.94);
    });
    if (!blob) throw new Error('封面数据编码失败');
    return blob;
  }

  window.addEventListener('message', async function(ev) {
    if (!ev.data || ev.data.type !== 'CURIO_CAPTURE_REQUEST') return;
    var requestId = ev.data.requestId;
    try {
      var blob = await rasterize();
      window.parent.postMessage({
        type: 'CURIO_CAPTURE_RESPONSE',
        requestId: requestId,
        blob: blob
      }, '*');
    } catch (err) {
      var message = err && err.message ? err.message : String(err);
      window.parent.postMessage({
        type: 'CURIO_CAPTURE_RESPONSE',
        requestId: requestId,
        error: message
      }, '*');
    }
  });
})();
</script>
`;
