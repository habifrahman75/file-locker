/**
 * FiLE LoCKeR — Management Page Client Script
 * Extracted from legacy Express SSR into a static Vercel page.
 * Sends the secret owner token via POST body so it never appears in backend URL logs.
 */

'use strict';

(function () {
  const cfg = window.FileLockerConfig;
  const esc = cfg.escapeHtml;
  const card = document.getElementById('manageCard');
  const fileId = cfg.getRouteFileId('manage');
  const params = new URLSearchParams(window.location.search);
  const ownerToken = params.get('token') || '';

  function renderError(title, message) {
    document.title = `${title} — FiLE LoCKeR`;
    card.className = 'card card-narrow';
    card.style.textAlign = 'center';
    card.innerHTML = `
      <div style="font-size:3rem;margin-bottom:1rem;">⚠️</div>
      <h1 class="page-title">${esc(title)}</h1>
      <p class="text-muted" style="margin-bottom:2rem;">${esc(message)}</p>
      <a href="/" class="btn btn-primary">← Go Home</a>
    `;
  }

  function copyField(inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const orig = btn.textContent;
    const markCopied = () => {
      btn.textContent = '✅ Copied!';
      btn.classList.add('btn-success');
      setTimeout(() => { btn.textContent = orig; btn.classList.remove('btn-success'); }, 2500);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(input.value)
        .then(markCopied)
        .catch(() => {
          input.select();
          try { document.execCommand('copy'); markCopied(); } catch (_) {}
        });
    } else {
      input.select();
      try { document.execCommand('copy'); markCopied(); } catch (_) {}
    }
  }

  function renderManageView(file) {
    card.className = 'card card-medium';
    card.style.textAlign = '';

    const shareLink = window.location.origin + file.shareLink;
    const manageLink = window.location.origin + file.manageLink;
    const statusCls = (file.status && file.status.cls) || 'status-active';
    const statusLabel = (file.status && file.status.label) || 'Active';
    const maxDlText = file.maxDownloads === 0 ? '∞ Unlimited' : String(file.maxDownloads);

    card.innerHTML = `
      <div class="brand-mini">
        <a href="/" class="brand-link">🔐 <strong>FiLE LoCKeR</strong></a>
      </div>

      <div class="manage-header">
        <h1 class="page-title">File Management</h1>
        <span class="status-pill ${esc(statusCls)}">${esc(statusLabel)}</span>
      </div>

      <div class="info-grid">
        <div class="info-row">
          <span class="info-label">File Name</span>
          <span class="info-value text-truncate" title="${esc(file.originalName)}">${esc(file.originalName)}</span>
        </div>
        <div class="info-row">
          <span class="info-label">File Size</span>
          <span class="info-value">${esc(cfg.formatBytes(file.fileSize))}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Uploaded</span>
          <span class="info-value">${esc(cfg.formatDate(file.createdAt))}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Expires</span>
          <span class="info-value">${esc(cfg.formatDate(file.expiresAt))}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Downloads</span>
          <span class="info-value">${esc(file.downloadCount)} / ${esc(maxDlText)}</span>
        </div>
      </div>

      <div class="section-divider"></div>

      <div class="form-group">
        <label class="field-label">Public Share Link</label>
        <div class="copy-row">
          <input type="text" id="shareLink" class="field-input" value="${esc(shareLink)}" readonly aria-label="Public share link" />
          <button class="btn btn-secondary copy-btn" id="copyShareBtn">📋 Copy</button>
        </div>
        <p class="field-hint">Share this with anyone who needs to download the file.</p>
      </div>

      <div class="form-group">
        <label class="field-label">Private Management Link</label>
        <div class="copy-row">
          <input type="text" id="manageLink" class="field-input" value="${esc(manageLink)}" readonly aria-label="Private management link" />
          <button class="btn btn-secondary copy-btn" id="copyManageBtn">📋 Copy</button>
        </div>
        <p class="field-hint field-hint-warning">⚠️ Keep this private. Anyone with this link can manage or delete this file.</p>
      </div>

      <div class="section-divider"></div>

      <div class="danger-zone">
        <h3>⚠️ Danger Zone</h3>
        <p class="text-muted">Permanently delete this file from the server. This action cannot be undone.</p>
        <button class="btn btn-danger" id="deleteBtn">🗑️ Delete File</button>
        <div id="deleteError" class="alert alert-error" style="display:none;margin-top:1rem;" role="alert"></div>
      </div>

      <div class="card-foot" style="justify-content:center;gap:1.5rem;">
        <a href="/upload" class="link-muted">Upload another file</a>
        <span class="text-muted">·</span>
        <a href="/" class="link-muted">Home</a>
      </div>
    `;

    document.getElementById('copyShareBtn').addEventListener('click', function () {
      copyField('shareLink', this);
    });
    document.getElementById('copyManageBtn').addEventListener('click', function () {
      copyField('manageLink', this);
    });
    document.getElementById('deleteBtn').addEventListener('click', confirmDelete);
  }

  async function confirmDelete() {
    if (!window.confirm('Are you sure you want to permanently delete this file? This cannot be undone.')) return;

    const btn = document.getElementById('deleteBtn');
    const errBox = document.getElementById('deleteError');
    errBox.style.display = 'none';
    btn.disabled = true;
    btn.textContent = '⏳ Deleting…';

    try {
      const resp = await fetch(cfg.apiUrl(`/api/delete/${encodeURIComponent(fileId)}`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ token: ownerToken }),
      });

      let data = {};
      try { data = await resp.json(); } catch (_) {}

      if (resp.ok && data.success) {
        card.innerHTML = `
          <div style="text-align:center;padding:2rem;">
            <div style="font-size:3rem;margin-bottom:1rem;">✅</div>
            <h2 style="margin-bottom:0.5rem;">File Deleted</h2>
            <p style="color:var(--text-muted);margin-bottom:2rem;">
              The file has been permanently removed from storage and the database.
            </p>
            <a href="/upload" class="btn btn-primary">Upload New File</a>
          </div>
        `;
      } else {
        errBox.textContent = data.error || 'Delete failed. Please try again.';
        errBox.style.display = 'block';
        btn.disabled = false;
        btn.textContent = '🗑️ Delete File';
      }
    } catch (_) {
      errBox.textContent = 'Network error. Please try again.';
      errBox.style.display = 'block';
      btn.disabled = false;
      btn.textContent = '🗑️ Delete File';
    }
  }

  async function init() {
    if (!cfg.isApiConfigured()) {
      renderError('Configuration Error', 'Backend API URL is not configured. Set API_URL in Vercel Environment Variables and redeploy.');
      return;
    }

    if (!fileId) {
      renderError('Not Found', 'This management link is missing a valid file ID.');
      return;
    }

    if (!ownerToken) {
      renderError('Access Denied', 'Invalid management token. Only the uploader can access this page.');
      return;
    }

    try {
      const resp = await fetch(cfg.apiUrl(`/api/manage/${encodeURIComponent(fileId)}`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ token: ownerToken }),
      });

      let data = {};
      try { data = await resp.json(); } catch (_) {}

      if (resp.status === 404 || resp.status === 400) {
        renderError('Not Found', data.error || 'This management link is invalid or the file has been deleted.');
        return;
      }

      if (resp.status === 403) {
        renderError('Access Denied', data.error || 'Invalid management token. Only the uploader can access this page.');
        return;
      }

      if (resp.status === 429) {
        renderError('Too Many Requests', data.error || 'Please wait 15 minutes before trying again.');
        return;
      }

      if (!resp.ok) {
        renderError('Server Error', data.error || 'Something went wrong. Please try again.');
        return;
      }

      renderManageView(data);
    } catch (_) {
      renderError('Connection Error', 'Could not reach the FiLE LoCKeR API server. Please try again in a moment.');
    }
  }

  init();
})();
