// For a version that doesn't start (app.js failed): the page still looks for a newer one, at each opening and every few
// minutes, and takes it. Kept apart from app.js and as plain as it can be, so that what broke the app can't break it.
(function () {
  var sw = navigator.serviceWorker;
  if (!sw) return;
  var START_MS = 10000; // app.js says it came up long before this
  var AGAIN_MS = 180000;
  var asked = false; // a newer version was told to take over: its arrival reloads the page
  function up() {
    return document.documentElement.getAttribute("data-up") === "1";
  }
  function look() {
    if (up() || document.hidden) return;
    sw.register("sw.js", { scope: "./", updateViaCache: "none" }).then(function (reg) {
      function take() {
        if (up() || !reg.waiting) return;
        asked = true;
        reg.waiting.postMessage("skip-waiting");
      }
      function watch() {
        if (reg.installing) reg.installing.addEventListener("statechange", take);
      }
      reg.addEventListener("updatefound", watch);
      watch();
      take();
      return reg.update().then(take);
    }).catch(function () {
      // no connection: the next look tries again
    });
  }
  // Only for a switch asked for here, so it can't go round and round: a reload needs yet another version to follow.
  sw.addEventListener("controllerchange", function () {
    if (!asked || up()) return;
    asked = false;
    location.reload();
  });
  setTimeout(look, START_MS);
  setInterval(look, AGAIN_MS);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) setTimeout(look, 1000);
  });
})();
