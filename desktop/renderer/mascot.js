// 몽실이: an original round white bunny that sits at a laptop. Drawn here so the app needs no image files.
// mood: "idle" (dot eyes), "happy" (smiling eyes, all done), "sleepy" (late at night)
window.mascotSVG = function (mood) {
  const eyes = mood === "happy"
    ? '<path d="M44 52q4-5 8 0M66 52q4-5 8 0" class="ln"/>'
    : mood === "sleepy"
      ? '<path d="M43 53h9M66 53h9" class="ln"/>'
      : '<ellipse cx="48" cy="52" rx="3.2" ry="3.8" class="eye"/><ellipse cx="70" cy="52" rx="3.2" ry="3.8" class="eye"/><circle cx="49.2" cy="50.6" r="1.1" fill="#fff"/><circle cx="71.2" cy="50.6" r="1.1" fill="#fff"/>';
  const mouth = mood === "happy" ? '<path d="M55 59q4 5 8 0" class="ln"/>' : '<path d="M56 59q3 3 6 0" class="ln"/>';
  return '<svg viewBox="0 0 130 106" xmlns="http://www.w3.org/2000/svg">' +
    '<style>.ln{fill:none;stroke:#4a3c42;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}.ol{stroke:#4a3c42;stroke-width:2.4;stroke-linejoin:round}.eye{fill:#4a3c42}</style>' +
    // ears
    '<g class="ears"><path class="ol" fill="#fff" d="M38 30C30 12 33 2 40 3s12 13 10 27z"/><path fill="var(--ear,#f6b6c8)" d="M40 26c-4-11-3-18 1-18s7 8 6 18z"/>' +
    '<path class="ol" fill="#fff" d="M68 30c2-14 9-26 16-26s7 11-3 28z"/><path fill="var(--ear,#f6b6c8)" d="M71 27c2-10 7-17 11-17s3 8-4 18z"/></g>' +
    // body
    '<path class="ol" fill="#fff" d="M59 24c22 0 36 14 36 33 0 20-15 30-36 30S23 77 23 57c0-19 14-33 36-33z"/>' +
    '<ellipse cx="38" cy="62" rx="6" ry="3.6" fill="var(--blush,#f9b9c9)" opacity=".85"/><ellipse cx="80" cy="62" rx="6" ry="3.6" fill="var(--blush,#f9b9c9)" opacity=".85"/>' +
    eyes + mouth +
    // tiny heart on the cheek side
    '<path fill="var(--accent,#ec6f8f)" d="M90 28c0-3 4-4 5-1 1-3 5-2 5 1 0 3-5 6-5 6s-5-3-5-6z"/>' +
    // laptop (lid low on the right so the face stays clear)
    '<path class="ol" fill="#e9e4e7" d="M70 76l32-4 3 22-32 4z"/><circle cx="88" cy="85" r="2.6" fill="#fff"/>' +
    '<path class="ol" fill="#d8d1d5" d="M40 98h68l-3 5H43z"/>' +
    // paw on the keyboard
    '<ellipse class="ol" cx="52" cy="92" rx="7" ry="5" fill="#fff"/>' +
    // mug
    '<path class="ol" fill="#fff" d="M110 84h11v9a5.5 5.5 0 0 1-11 0z"/><path class="ln" d="M121 87h2a2.6 2.6 0 0 1 0 5.2h-2"/><path fill="var(--accent,#ec6f8f)" d="M112 88h7v3h-7z" opacity=".7"/>' +
    '<path class="ln" d="M113.5 80q-2-3 0-6M117.5 80q-2-3 0-6" stroke-width="1.6" opacity=".55"/>' +
    '</svg>';
};
