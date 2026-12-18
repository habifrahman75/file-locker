/**
 * FiLE LoCKeR — Download Page Client Script
 * Extracted from legacy Express SSR into a static Vercel page.
 */

'use strict';

(function () {
  const cfg = window.FileLockerConfig;
  const esc = cfg.escapeHtml;
  const card = document.getElementById('downloadCard');
  const fileId = cfg.getRouteFileId('download-page');

  const DL_ERROR_MESSAGES = {
    INVALID_TOKEN: 'Your download link expired or was already used. Please re-enter the password to download again.',
    EXPIRED: 'This file has expired and is no longer available for download.',
    LIMIT_REACHED: 'This file has reached its maximum number of downloads.',
    FILE_MISSING: 'The file could not be found in storage.',
    NOT_FOUND: 'This file does not exist or has been removed.',
    DOWNLOAD_FAILED: 'Download failed. Please try again.',
  };

  function renderError(title, message) {
    document.title = `${title} — FiLE LoCKeR`;
    card.style.textAlign = 'center';
    card.innerHTML = `
      <div style="font-size:3rem;margin-bottom:1rem;">⚠️</div>
      <h1 class="page-title">${esc(title)}</h1>
      <p class="text-muted" style="margin-bottom:2rem;">${esc(message)}</p>
      <a href="/" class="btn btn-primary">← Go Home</a>
    `;
  }

  function togglePwd(id, btn) {
    const el = document.getElementById(id);
    if (!el) return;
    const isHidden = el.type === 'password';
    el.type = isHidden ? 'text' : 'password';
    btn.querySelector('.eye-icon').textContent = isHidden ? '🙈' : '👁';
  }

  function renderDownloadForm(file, initialError) {
    card.style.textAlign = '';
    const metaParts = [cfg.formatBytes(file.fileSize)];
    if (file.hoursLeft > 0) metaParts.push(`Expires in ${file.hoursLeft}h`);
    if (file.downloadsLeft !== null && file.downloadsLeft !== undefined) {
      metaParts.push(`${file.downloadsLeft} download${file.downloadsLeft !== 1 ? 's' : ''} left`);
    }

    const metaHtml = metaParts
      .map((part, idx) => (idx === 0 ? `<span>${esc(part)}</span>` : `<span class="meta-sep">·</span><span>${esc(part)}</span>`))
      .join('');

    card.innerHTML = `
      <div class="brand-mini">
        <a href="/" class="brand-link">🔐 <strong>FiLE LoCKeR</strong></a>
      </div>

      <h1 class="page-title" style="margin-top:1.5rem;">Download File</h1>

      <div class="file-preview-card">
        <div class="file-icon-circle">📄</div>
        <div class="file-preview-info">
          <div class="file-preview-name" title="${esc(file.originalName)}">${esc(file.originalName)}</div>
          <div class="file-preview-meta">${metaHtml}</div>
        </div>
      </div>

      <div id="errorBox" class="alert alert-error" style="display:${initialError ? 'block' : 'none'};" role="alert">${esc(initialError || '')}</div>

      <div class="form-group">
        <label class="field-label" for="dlPassword">Password</label>
        <div class="input-icon-wrap">
          <input
            type="password"
            id="dlPassword"
            class="field-input"
            placeholder="Enter the file password"
            autocomplete="current-password"
            aria-label="File password"
          />
          <button type="button" class="input-toggle-btn" id="togglePwdBtn" aria-label="Toggle password visibility">
            <span class="eye-icon">👁</span>
          </button>
        </div>
      </div>

      <button id="dlBtn" class="btn btn-primary btn-full">
        <span id="dlBtnText">🔓 Download File</span>
      </button>

      <div class="card-foot">
        <a href="/" class="link-muted">← Back to Home</a>
      </div>
    `;

    document.getElementById('togglePwdBtn').addEventListener('click', function () {
      togglePwd('dlPassword', this);
    });
    document.getElementById('dlBtn').addEventListener('click', handleDownload);
    document.getElementById('dlPassword').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') handleDownload();
    });
  }

  async function handleDownload() {
    const password = document.getElementById('dlPassword').value;
    const errBox = document.getElementById('errorBox');
    const btn = document.getElementById('dlBtn');
    const btnText = document.getElementById('dlBtnText');

    errBox.style.display = 'none';

    if (!password) {
      errBox.textContent = 'Please enter the password.';
      errBox.style.display = 'block';
      return;
    }

    btn.disabled = true;
    btnText.textContent = '⏳ Verifying…';

    try {
      const resp = await fetch(cfg.apiUrl(`/api/verify/${encodeURIComponent(fileId)}`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ password }),
      });

      let data = {};
      try { data = await resp.json(); } catch (_) {}

      if (resp.status === 429) {
        errBox.textContent = data.error || 'Too many attempts. Please wait 15 minutes.';
        errBox.style.display = 'block';
        btnText.textContent = '⏳ Rate Limited';
        return;
      }

      if (!resp.ok) {
        errBox.textContent = data.error || 'Incorrect password.';
        errBox.style.display = 'block';
        btn.disabled = false;
        btnText.textContent = '🔓 Download File';
        return;
      }

      // Navigate to one-time download URL — browser handles streaming/redirect natively
      btnText.textContent = '⬇️ Starting Download…';
      const downloadPath = data.downloadPath || `/dl/${encodeURIComponent(fileId)}/${encodeURIComponent(data.downloadToken)}`;
      window.location.href = cfg.apiUrl(downloadPath);

      setTimeout(() => {
        btn.disabled = false;
        btnText.textContent = '🔓 Download File';
      }, 4000);
    } catch (_) {
      errBox.textContent = 'Network error. Please try again.';
      errBox.style.display = 'block';
      btn.disabled = false;
      btnText.textContent = '🔓 Download File';
    }
  }

  async function init() {
    if (!cfg.isApiConfigured()) {
      renderError('Configuration Error', 'Backend API URL is not configured. Set API_URL in Vercel Environment Variables and redeploy.');
      return;
    }

    if (!fileId) {
      renderError('File Not Found', 'This file link is missing a valid file ID.');
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const dlErrorCode = params.get('dlError');
    const initialError = dlErrorCode ? (DL_ERROR_MESSAGES[dlErrorCode] || 'Download could not be completed.') : '';

    // Clean dlError query param from address bar after reading it
    if (dlErrorCode && window.history && window.history.replaceState) {
      params.delete('dlError');
      const remaining = params.toString();
      const nextUrl = window.location.pathname + (remaining ? '?' + remaining : '');
      window.history.replaceState({}, '', nextUrl);
    }

    try {
      const resp = await fetch(cfg.apiUrl(`/api/files/${encodeURIComponent(fileId)}`), {
        headers: { Accept: 'application/json' },
      });

      let data = {};
      try { data = await resp.json(); } catch (_) {}

      if (resp.status === 404 || resp.status === 400) {
        renderError('File Not Found', data.error || 'This file does not exist or has been removed.');
        return;
      }

      if (resp.status === 410) {
        const title = data.code === 'LIMIT_REACHED' ? 'Download Limit Reached' : 'File Expired';
        renderError(title, data.error || 'This file is no longer available for download.');
        return;
      }

      if (!resp.ok) {
        renderError('Server Error', data.error || 'Something went wrong. Please try again.');
        return;
      }

      renderDownloadForm(data, initialError);
    } catch (_) {
      renderError('Connection Error', 'Could not reach the FiLE LoCKeR API server. Please try again in a moment.');
    }
  }

  init();
})();
