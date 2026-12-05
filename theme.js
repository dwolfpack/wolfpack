// Runs before first paint so there's no light flash. Themes: "black" (default), "light", "system".
(function () {
  var pref;
  try { pref = localStorage.getItem("sw.theme"); } catch (e) {}
  pref = pref || "black";
  var mq = window.matchMedia("(prefers-color-scheme: dark)");
  function apply() {
    var t = pref === "system" ? (mq.matches ? "black" : "light") : pref;
    document.documentElement.setAttribute("data-theme", t);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", t === "black" ? "#000000" : "#F6F5FA");
  }
  apply();
  mq.addEventListener("change", apply);
  window.swTheme = {
    get: function () { return pref; },
    set: function (v) { pref = v; try { localStorage.setItem("sw.theme", v); } catch (e) {} apply(); },
  };
})();
