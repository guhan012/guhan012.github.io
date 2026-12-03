'use strict';
(function (root) {
  // Generated catalogue entries. Edit the reviewed packs and run the offline exporter.
  const entries = /* catalogue:start */ [
  {
    "id": "cyber",
    "version": 1,
    "title": "Cybersecurity foundations: Trust and access",
    "subject": "Cybersecurity",
    "minutes": 7,
    "lab": "defensive-privacy",
    "source": "NIST CSRC glossary — least privilege",
    "source_url": "https://csrc.nist.gov/glossary/term/least_privilege",
    "path": "/static/academy-elective-cyber-v1.json",
    "concept": "cybersecurity",
    "bytes": 2277,
    "sha256": "e0a1b0dd758a8febe03a3da07430688f328fa3d84f3dda259b7b77ec39fbb908"
  },
  {
    "id": "xr",
    "version": 1,
    "title": "XR foundations: Space and perspective",
    "subject": "XR",
    "minutes": 7,
    "lab": "xr-perspective",
    "source": "MDN WebXR — A perspective retrospective",
    "source_url": "https://developer.mozilla.org/en-US/docs/Web/API/WebXR_Device_API/Perspective",
    "path": "/static/academy-elective-xr-v1.json",
    "concept": "xr_3d",
    "bytes": 2277,
    "sha256": "1a880dd0b4059aa4064c3670cc9752f3133cd45fb6df2a1b076740e61e1821b2"
  },
  {
    "id": "cyber-account-auth",
    "version": 1,
    "title": "Protect an account with a passkey",
    "subject": "Cybersecurity",
    "minutes": 6,
    "lab": "defensive-privacy",
    "source": "CISA — Mobile Communications Best Practice Guidance",
    "source_url": "https://www.cisa.gov/sites/default/files/2024-12/guidance-mobile-communications-best-practices.pdf#page=2",
    "path": "/static/academy-elective-cyber-account-auth-v1.json",
    "concept": "cybersecurity",
    "bytes": 2678,
    "sha256": "53665db3333693244e0099d8f1fafe5d6abdd6fc9794c6ecb0bf87a3769c9866"
  },
  {
    "id": "cyber-backup-restore",
    "version": 1,
    "title": "Prove that a backup can restore",
    "subject": "Cybersecurity",
    "minutes": 7,
    "lab": "defensive-privacy",
    "source": "CISA and MS-ISAC — Ransomware Guide, backup preparation",
    "source_url": "https://www.cisa.gov/sites/default/files/publications/CISA_MS-ISAC_Ransomware%20Guide_S508C_.pdf#page=3",
    "path": "/static/academy-elective-cyber-backup-restore-v1.json",
    "concept": "cybersecurity",
    "bytes": 2661,
    "sha256": "298fdb3c8dee42251d3f3a42185b4e38482346148275f55c28c0439859e803a6"
  },
  {
    "id": "cyber-safe-updates",
    "version": 1,
    "title": "Recognise a trustworthy update",
    "subject": "Cybersecurity",
    "minutes": 5,
    "lab": "defensive-privacy",
    "source": "CISA — Secure Our World, Four Easy Ways to Stay Safe Online",
    "source_url": "https://www.cisa.gov/sites/default/files/2024-09/Secure-Our-World-4-Easy-Ways-Stay-Safe-Online-Tip-Sheet.pdf#page=2",
    "path": "/static/academy-elective-cyber-safe-updates-v1.json",
    "concept": "cybersecurity",
    "bytes": 2432,
    "sha256": "2345a33962e26fdcc2571c55b68c487938af9a1fe176b98c1030245f0ede440c"
  },
  {
    "id": "cyber-data-minimisation",
    "version": 1,
    "title": "Collect only the data a feature needs",
    "subject": "Cybersecurity",
    "minutes": 6,
    "lab": "defensive-privacy",
    "source": "Information Commissioner’s Office — Data minimisation",
    "source_url": "https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/data-protection-principles/a-guide-to-the-data-protection-principles/data-minimisation/",
    "path": "/static/academy-elective-cyber-data-minimisation-v1.json",
    "concept": "cybersecurity",
    "bytes": 2679,
    "sha256": "e9e01d3b33430fc65e4cda8cf1b482d9195ba13a22a2a2ab145a8fde2137e85a"
  },
  {
    "id": "xr-reference-spaces",
    "version": 1,
    "title": "Place XR objects in the right reference space",
    "subject": "XR",
    "minutes": 7,
    "lab": "matrix",
    "source": "W3C — WebXR Device API, XRReferenceSpace",
    "source_url": "https://www.w3.org/TR/webxr/#xrreferencespace-interface",
    "path": "/static/academy-elective-xr-reference-spaces-v1.json",
    "concept": "xr_3d",
    "bytes": 2833,
    "sha256": "e891445ef45620a2d8c51999a6e1d8f784e3e92f8665045d3b5d4e2490baf183"
  },
  {
    "id": "xr-tracking-gaps",
    "version": 1,
    "title": "Handle a gap in XR tracking",
    "subject": "XR",
    "minutes": 6,
    "lab": "xr-perspective",
    "source": "W3C — WebXR Device API, spatial tracking and emulated positions",
    "source_url": "https://www.w3.org/TR/webxr/#spatial-tracking",
    "path": "/static/academy-elective-xr-tracking-gaps-v1.json",
    "concept": "xr_3d",
    "bytes": 2761,
    "sha256": "e0a2bcee75a197623e923595d425b8c97025099751ccf607f7ac1116e8fc809d"
  },
  {
    "id": "xr-input-alternatives",
    "version": 1,
    "title": "Give an XR action more than one control",
    "subject": "XR",
    "minutes": 6,
    "lab": "xr-perspective",
    "source": "W3C — XR Accessibility User Requirements, gestural interfaces and interactions",
    "source_url": "https://www.w3.org/TR/xaur/",
    "path": "/static/academy-elective-xr-input-alternatives-v1.json",
    "concept": "xr_3d",
    "bytes": 2678,
    "sha256": "c4693d48b4967653894103c55751eeaf3135f16cf44c7b2478eecac310f17df6"
  },
  {
    "id": "xr-motion-choices",
    "version": 1,
    "title": "Design a lower-motion route through XR",
    "subject": "XR",
    "minutes": 7,
    "lab": "xr-perspective",
    "source": "W3C — XR Accessibility User Requirements, vestibular disorders and photosensitivity",
    "source_url": "https://www.w3.org/TR/xaur/",
    "path": "/static/academy-elective-xr-motion-choices-v1.json",
    "concept": "xr_3d",
    "bytes": 2591,
    "sha256": "fe952494c618632c7c84350224782b261cc1c2d5e0b716fa1efacba22ecdf344"
  }
] /* catalogue:end */;
  const byId = new Map(entries.map(entry => [entry.id, Object.freeze(entry)]));
  const byPath = new Map(entries.map(entry => [entry.path, entry]));
  const cacheName = 'academy-electives-v1';

  function route(path) {
    if (typeof path !== 'string') return null;
    const match = /^\/elective\/([a-z][a-z0-9-]{1,31})(\/read)?$/.exec(path);
    return match && byId.has(match[1]) ? {id: match[1], read: Boolean(match[2])} : null;
  }

  async function read(id, response) {
    const expected = byId.get(id);
    if (!expected || !response?.ok || !response.body) return null;
    try {
      const declared = response.headers.get('content-length');
      if (declared !== null && !response.headers.has('content-encoding') && Number(declared) !== expected.bytes) return null;
      const raw = new Uint8Array(expected.bytes);
      const reader = response.body.getReader();
      let length = 0;
      try {
        for (;;) {
          const {done, value} = await reader.read();
          if (done) break;
          if (length + value.byteLength > raw.length) {
            reader.cancel().catch(() => {});
            return null;
          }
          raw.set(value, length);
          length += value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
      if (length !== expected.bytes) return null;
      const digest = new Uint8Array(await root.crypto.subtle.digest('SHA-256', raw));
      if (Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') !== expected.sha256) return null;
      return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(raw));
    } catch {
      return null;
    }
  }

  const api = Object.freeze({entries: Object.freeze(entries), cacheName, route, read,
    get: id => byId.get(id), resolve: path => byPath.get(path)});
  root.PikachuAcademyElectives = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
