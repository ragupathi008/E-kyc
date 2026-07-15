(function () {
  "use strict";

  // Ordered list of step keys — must match the `data-step` attributes in index.html
  const STEP_ORDER = [
    "landing",
    "personal-details",
    "applicant_face",
    "applicant_aadhaar",
    "applicant_pan",
    "applicant_ration",
    "co-details",
    "co_face",
    "co_aadhaar",
    "co_pan",
    "co_ration",
    "review",
    "success",
  ];

  const DOC_TITLES = {
    applicant_face: "Applicant — Face Photo",
    applicant_aadhaar: "Applicant — Aadhaar Card",
    applicant_pan: "Applicant — PAN Card",
    applicant_ration: "Applicant — Ration Card",
    co_face: "Co-Applicant — Face Photo",
    co_aadhaar: "Co-Applicant — Aadhaar Card",
    co_pan: "Co-Applicant — PAN Card",
    co_ration: "Co-Applicant — Ration Card",
  };

  let currentIndex = 0;
  let activeStream = null; // MediaStream for whichever camera step is showing
  const capturedBlobs = {}; // step -> Blob (in-memory, cleared once uploaded)

  const wizard = document.getElementById("wizard");
  const progressWrap = document.getElementById("progressWrap");
  const progressFill = document.getElementById("progressFill");
  const progressLabel = document.getElementById("progressLabel");
  const toastEl = document.getElementById("toast");

  function toast(msg, type) {
    toastEl.textContent = msg;
    toastEl.className = "toast show" + (type === "error" ? " error" : "");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (toastEl.className = "toast"), 3200);
  }

  function stepEl(key) {
    return wizard.querySelector(`.step[data-step="${key}"]`);
  }

  function stopActiveStream() {
    if (activeStream) {
      activeStream.getTracks().forEach((t) => t.stop());
      activeStream = null;
    }
  }

  function updateProgress() {
    // Progress is meaningless on landing/success; show it in between.
    if (currentIndex === 0 || currentIndex === STEP_ORDER.length - 1) {
      progressWrap.style.display = "none";
      return;
    }
    progressWrap.style.display = "block";
    const totalMiddleSteps = STEP_ORDER.length - 2; // exclude landing + success
    const stepNum = currentIndex; // landing is 0, so index itself = step number
    const pct = Math.round((stepNum / totalMiddleSteps) * 100);
    progressFill.style.width = pct + "%";
    progressLabel.textContent = `Step ${stepNum} of ${totalMiddleSteps}`;
  }

  function goTo(index) {
    stopActiveStream();
    const prev = stepEl(STEP_ORDER[currentIndex]);
    if (prev) prev.classList.remove("active");
    currentIndex = index;
    const next = stepEl(STEP_ORDER[currentIndex]);
    if (next) next.classList.add("active");
    updateProgress();
    window.scrollTo({ top: 0, behavior: "smooth" });

    const key = STEP_ORDER[currentIndex];
    if (next && next.hasAttribute("data-camera-step")) {
      initCameraStep(next);
    }
    if (key === "review") {
      populateReview();
    }
  }

  function goNext() {
    if (currentIndex < STEP_ORDER.length - 1) goTo(currentIndex + 1);
  }
  function goBack() {
    if (currentIndex > 0) goTo(currentIndex - 1);
  }

  // Wire up all "Back" buttons
  document.querySelectorAll("[data-back]").forEach((btn) => {
    btn.addEventListener("click", goBack);
  });

  // --------------------------------------------------------------------
  // Start
  // --------------------------------------------------------------------
  document.getElementById("startBtn").addEventListener("click", async () => {
    try {
      const res = await fetch("/api/start", { method: "POST" });
      if (!res.ok) throw new Error("start failed");
      goNext();
    } catch (e) {
      toast("Could not start a new application. Please try again.", "error");
    }
  });

  document.getElementById("restartBtn").addEventListener("click", () => {
    window.location.reload();
  });

  // --------------------------------------------------------------------
  // Personal details form
  // --------------------------------------------------------------------
  function clearFieldErrors(prefix) {
    document.getElementById(prefix + "_name_err").textContent = "";
    document.getElementById(prefix + "_dob_err").textContent = "";
  }

  async function submitDetailsForm(prefix, url) {
    clearFieldErrors(prefix);
    const name = document.getElementById(prefix + "_name").value.trim();
    const dob = document.getElementById(prefix + "_dob").value;

    let hasError = false;
    if (!name) {
      document.getElementById(prefix + "_name_err").textContent = "Full name is required.";
      hasError = true;
    }
    if (!dob) {
      document.getElementById(prefix + "_dob_err").textContent = "Date of birth is required.";
      hasError = true;
    }
    if (hasError) return;

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ full_name: name, dob: dob }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.errors) {
          if (data.errors.full_name)
            document.getElementById(prefix + "_name_err").textContent = data.errors.full_name;
          if (data.errors.dob)
            document.getElementById(prefix + "_dob_err").textContent = data.errors.dob;
        } else {
          toast(data.error || "Something went wrong.", "error");
        }
        return;
      }
      goNext();
    } catch (e) {
      toast("Network error. Please try again.", "error");
    }
  }

  document.getElementById("personalForm").addEventListener("submit", (e) => {
    e.preventDefault();
    submitDetailsForm("pd", "/api/personal-details");
  });

  document.getElementById("coForm").addEventListener("submit", (e) => {
    e.preventDefault();
    submitDetailsForm("co", "/api/co-applicant-details");
  });

  // --------------------------------------------------------------------
  // Camera steps (shared logic for all 8 capture steps)
  // --------------------------------------------------------------------
  async function initCameraStep(sectionEl) {
    const step = sectionEl.getAttribute("data-camera-step");
    const box = sectionEl.querySelector('[data-role="camera-box"]');
    const continueBtn = sectionEl.querySelector("[data-camera-continue]");
    continueBtn.disabled = true;
    box.innerHTML = "";

    const status = document.createElement("div");
    status.className = "cam-status";
    status.textContent = "Requesting camera access…";
    sectionEl.querySelector(".card").insertBefore(status, sectionEl.querySelector(".btn-row"));

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
    } catch (err) {
      status.textContent =
        "Camera access was denied or is unavailable. Please allow camera permission and reload this step.";
      status.className = "cam-status error";
      box.innerHTML = '<div class="cam-placeholder">📷 Camera unavailable</div>';
      const retryBtn = document.createElement("button");
      retryBtn.className = "cam-action-btn retake";
      retryBtn.textContent = "Retry Camera";
      retryBtn.style.margin = "10px auto 0";
      retryBtn.style.display = "block";
      retryBtn.addEventListener("click", () => initCameraStep(sectionEl));
      sectionEl.querySelector(".card").insertBefore(retryBtn, sectionEl.querySelector(".btn-row"));
      return;
    }

    activeStream = stream;
    status.textContent = "Camera ready. Position yourself and capture when ready.";

    const video = document.createElement("video");
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.srcObject = stream;
    box.appendChild(video);

    const overlay = document.createElement("div");
    overlay.className = "cam-overlay";
    const captureBtn = document.createElement("button");
    captureBtn.className = "cam-action-btn";
    captureBtn.textContent = "Capture Photo";
    overlay.appendChild(captureBtn);
    box.appendChild(overlay);

    captureBtn.addEventListener("click", () => {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      canvas.toBlob(
        async (blob) => {
          if (!blob) {
            status.textContent = "Capture failed. Please try again.";
            status.className = "cam-status error";
            return;
          }
          capturedBlobs[step] = blob;
          stopActiveStream();

          // Show captured preview + retake option
          const previewUrl = URL.createObjectURL(blob);
          box.innerHTML = `<img class="captured-preview" src="${previewUrl}" alt="Captured photo" />`;
          const retakeOverlay = document.createElement("div");
          retakeOverlay.className = "cam-overlay";
          const retakeBtn = document.createElement("button");
          retakeBtn.className = "cam-action-btn retake";
          retakeBtn.textContent = "Retake";
          retakeBtn.addEventListener("click", () => initCameraStep(sectionEl));
          retakeOverlay.appendChild(retakeBtn);
          box.appendChild(retakeOverlay);

          status.textContent = "Uploading capture…";
          status.className = "cam-status";

          try {
            const form = new FormData();
            form.append("step", step);
            form.append("image", blob, step + ".jpg");
            const res = await fetch("/api/capture", { method: "POST", body: form });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || "Upload failed");
            status.textContent = "Captured and saved successfully.";
            status.className = "cam-status success";
            continueBtn.disabled = false;
          } catch (err) {
            status.textContent = "Could not save the image. Please retake.";
            status.className = "cam-status error";
          }
        },
        "image/jpeg",
        0.9
      );
    });
  }

  document.querySelectorAll("[data-camera-continue]").forEach((btn) => {
    btn.addEventListener("click", goNext);
  });

  // --------------------------------------------------------------------
  // Review
  // --------------------------------------------------------------------
  async function populateReview() {
    const grid = document.getElementById("reviewGrid");
    grid.innerHTML = '<p class="muted">Loading your details…</p>';
    try {
      const res = await fetch("/api/application");
      const data = await res.json();
      const a = data.application;
      if (!a) {
        grid.innerHTML = '<p class="muted">No application data found.</p>';
        return;
      }
      grid.innerHTML = `
        <div class="review-block">
          <h3>Applicant</h3>
          <div class="rf"><b>Name:</b> ${escapeHtml(a.applicant_name || "—")}</div>
          <div class="rf"><b>DOB:</b> ${escapeHtml(a.applicant_dob || "—")}</div>
          <div class="review-thumbs">
            ${thumb(a.applicant_face_path_url, "Face")}
            ${thumb(a.applicant_aadhaar_path_url, "Aadhaar")}
            ${thumb(a.applicant_pan_path_url, "PAN")}
            ${thumb(a.applicant_ration_path_url, "Ration")}
          </div>
        </div>
        <div class="review-block">
          <h3>Co-Applicant</h3>
          <div class="rf"><b>Name:</b> ${escapeHtml(a.co_name || "—")}</div>
          <div class="rf"><b>DOB:</b> ${escapeHtml(a.co_dob || "—")}</div>
          <div class="review-thumbs">
            ${thumb(a.co_face_path_url, "Face")}
            ${thumb(a.co_aadhaar_path_url, "Aadhaar")}
            ${thumb(a.co_pan_path_url, "PAN")}
            ${thumb(a.co_ration_path_url, "Ration")}
          </div>
        </div>
      `;
    } catch (e) {
      grid.innerHTML = '<p class="muted">Could not load review data.</p>';
    }
  }

  function thumb(url, label) {
    if (!url) return "";
    return `<img src="${url}" alt="${label}" title="${label}" />`;
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  document.getElementById("submitBtn").addEventListener("click", async () => {
    const submitBtn = document.getElementById("submitBtn");
    submitBtn.disabled = true;
    submitBtn.textContent = "Submitting…";
    try {
      const res = await fetch("/api/submit", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error || "Please complete all steps before submitting.", "error");
        submitBtn.disabled = false;
        submitBtn.textContent = "Submit Application";
        return;
      }
      goNext(); // -> success step
    } catch (e) {
      toast("Network error during submission.", "error");
      submitBtn.disabled = false;
      submitBtn.textContent = "Submit Application";
    }
  });

  // --------------------------------------------------------------------
  // Dark mode
  // --------------------------------------------------------------------
  const darkToggle = document.getElementById("darkModeToggle");
  function applyDarkPref() {
    const pref = localStorage.getItem("kyc_dark_mode");
    if (pref === "1") {
      document.body.classList.add("dark");
      darkToggle.textContent = "☀️";
    }
  }
  darkToggle.addEventListener("click", () => {
    const isDark = document.body.classList.toggle("dark");
    darkToggle.textContent = isDark ? "☀️" : "🌙";
    localStorage.setItem("kyc_dark_mode", isDark ? "1" : "0");
  });
  applyDarkPref();

  updateProgress();
})();
