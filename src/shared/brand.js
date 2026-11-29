// Single place for the product's identity. Change the name here (and in
// package.json "productName", build/electron-builder.base.json "appId") to rebrand the whole app.
'use strict';

const BRAND = {
  name: 'Halyra Focus',
  short: 'HalyraFocus',
  appId: 'com.halyra.focus',
  helperLabel: 'com.halyra.focus.helper',
  website: 'https://tibi772.github.io/halyra-focus/', // change when a custom domain is set (website-src/site.config.json)
  repo: 'https://github.com/Tibi772/halyra-focus',
  // Optional: a Tally / Google Forms link for feedback. Empty = GitHub issue forms.
  feedbackForm: '',
  hostsMarkerBegin: '# >>> HalyraFocus BEGIN (managed, do not edit)',
  hostsMarkerEnd: '# <<< HalyraFocus END',
};

if (typeof module !== 'undefined' && module.exports) module.exports = BRAND;
else if (typeof window !== 'undefined') window.BRAND = BRAND;
