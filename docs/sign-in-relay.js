// Meta sends the founder back only to https addresses. An HQ reached by plain http inside a Tailscale or home network
// registers sign-in-relay.html on an https website instead (sign_in_relay in config/instance.json). HQ put its own
// address in the state's first part; this script passes the answer on to HQ's way back. It goes only to http addresses
// that exist inside a private network, so nobody can use the page to send visitors or a sign-in's answer elsewhere.
(function () {
  var PRIVATE = new RegExp("^http://(?:"
    + "[a-z][a-z0-9-]*" // a machine's short name
    + "|(?:[a-z0-9-]+\\.)+(?:ts\\.net|local|internal)"
    + "|10(?:\\.\\d{1,3}){3}|192\\.168(?:\\.\\d{1,3}){2}|172\\.(?:1[6-9]|2\\d|3[01])(?:\\.\\d{1,3}){2}"
    + "|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])(?:\\.\\d{1,3}){2}" // Tailscale
    + ")(?::\\d{1,5})?$", "i");
  var state = new URLSearchParams(location.search).get("state") || "";
  var dot = state.indexOf(".");
  var origin = "";
  try {
    origin = dot > 0 ? atob(state.slice(0, dot).replace(/-/g, "+").replace(/_/g, "/")) : "";
  } catch (e) {
    origin = "";
  }
  if (PRIVATE.test(origin)) location.replace(origin + "/connect/callback" + location.search);
  else document.getElementById("t").textContent = "This page only brings you back to HQ after a sign-in, and this was none.";
})();
