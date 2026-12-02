<?php
$pluginName = "fpp-phone-sync";
$cfg = @parse_ini_file($settings['mediaDirectory'] . "/config/plugin." . $pluginName);
$port = isset($cfg['Port']) && $cfg['Port'] != "" ? intval($cfg['Port']) : 8099;
$forwardTo = isset($cfg['ForwardTo']) ? $cfg['ForwardTo'] : "";

function ps_fetch($url) {
    $body = false;
    if (function_exists("curl_init")) {
        $ch = curl_init($url);
        curl_setopt_array($ch, array(
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 1,
            CURLOPT_TIMEOUT => 2,
        ));
        $body = curl_exec($ch);
        curl_close($ch);
    } else {
        $ctx = stream_context_create(array("http" => array("timeout" => 2)));
        $body = @file_get_contents($url, false, $ctx);
    }
    return ($body === false || $body === "") ? null : $body;
}

// FPP's Content-Security-Policy connect-src is 'self', so the browser cannot
// fetch :8099 from this page. Proxy both the local plugin and, when ForwardTo
// is set, the Home Assistant add-on (same host, HTTP 8099).
if (isset($_GET['json'])) {
    header("Content-Type: application/json");
    header("Cache-Control: " . "no-store");
    $which = isset($_GET['addon']) ? "addon" : "plugin";
    if ($which === "addon") {
        $host = $forwardTo;
        if (strpos($host, ":") !== false) $host = substr($host, 0, strrpos($host, ":"));
        $addonPort = isset($cfg['AddonHttpPort']) && $cfg['AddonHttpPort'] != "" ? intval($cfg['AddonHttpPort']) : 8099;
        $url = "http://" . $host . ":" . $addonPort . "/status.json";
        $body = $host ? ps_fetch($url) : null;
        if ($body === null) {
            http_response_code(502);
            echo "{\"error\":\"add-on not reachable at " . $url . "\"}";
        } else {
            echo $body;
        }
    } else {
        $body = ps_fetch("http://127.0.0.1:" . $port . "/status.json");
        if ($body === null) {
            http_response_code(502);
            echo "{\"error\":\"plugin not reachable on 127.0.0.1:" . $port . "\"}";
        } else {
            echo $body;
        }
    }
    exit;
}
?>
<div>
<h2>Phone Sync</h2>
<p>Visitor link: <a id="psLink" target="_blank"></a> &nbsp; <a id="psQr" target="_blank">Printable QR sign</a>
  &nbsp; <a id="psStatusPage" target="_blank">Add-on status</a></p>
<pre id="psStatus">loading...</pre>
<div id="psPhones" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px"></div>
<script>
(function () {
  var port = <?php echo $port; ?>;
  var hasFwd = <?php echo $forwardTo !== "" ? "true" : "false"; ?>;
  var base = location.protocol + "//" + location.hostname + ":" + port + "/";
  var a = document.getElementById("psLink"); a.href = base; a.textContent = base;
  document.getElementById("psQr").href = base + "qr.html";
  document.getElementById("psStatusPage").href = base + "status.html";
  var proxy = "plugin.php?plugin=fpp-phone-sync&page=status.php&nopage=1&json=1";
  var hist = {};
  function cls(v) { var a = Math.abs(v); return a < 30 ? "#0a8a3a" : a < 80 ? "#8a7a0a" : "#b3001b"; }
  function paint(cv, arr) {
    var w = cv.width, h = cv.height, ctx = cv.getContext("2d");
    ctx.clearRect(0,0,w,h);
    ctx.strokeStyle = "#ccc"; ctx.beginPath(); ctx.moveTo(0,h/2); ctx.lineTo(w,h/2); ctx.stroke();
    if (!arr || arr.length < 2) return;
    ctx.beginPath();
    arr.forEach(function (v, i) {
      var x = i * (w-2) / Math.max(1, arr.length-1) + 1;
      var y = h/2 - ((v||0) / 80) * (h/2 - 4);
      i ? ctx.lineTo(x,y) : ctx.moveTo(x,y);
    });
    ctx.strokeStyle = cls(arr[arr.length-1]||0); ctx.lineWidth = 2; ctx.stroke();
  }
  function rate(c) { return c && c.count > 1 && c.meanGapMs > 0 ? (1000 / c.meanGapMs).toFixed(1) + "/s (gaps > 100 ms: " + c.gapsOver100ms + ")" : "none yet"; }
  function fill(j, label) {
    if (j.error) return label + ": " + j.error + "\n";
    var m = j.cbStats ? j.cbStats.media : null, q = j.cbStats ? j.cbStats.seq : null;
    var st = j.state || {};
    var src = (j.input && j.input.active) ? j.input.active : (j.server || "plugin");
    return label + " v" + j.version + (j.server ? " (" + j.server + ")" : "") +
      "\n  phones connected : " + j.clients +
      (j.multiSyncSending != null ? "\n  MultiSync sending: " + (j.multiSyncSending ? "ON" : "OFF  <-- enable Send MultiSync") : "") +
      (j.input ? "\n  timing input     : " + src + "  (relay packets " + j.input.relayPackets + ")" : "") +
      "\n  now playing      : " + (st.playing ? st.file + " @ " + st.pos.toFixed(1) + " s" : "idle") +
      "\n  media sync rate  : " + rate(m) + "\n";
  }
  function cards(j) {
    var box = document.getElementById("psPhones");
    var list = (j && j.phones) || [];
    var seen = {};
    list.forEach(function (p) {
      var name = p.name || ("phone-" + p.id);
      seen[name] = 1;
      if (p.errMs != null) { (hist[name] = hist[name] || []).push(p.errMs); if (hist[name].length > 120) hist[name].shift(); }
      var card = document.getElementById("fpp-p-" + name);
      if (!card) {
        card = document.createElement("div");
        card.id = "fpp-p-" + name;
        card.style.cssText = "background:#f4f4f4;border-radius:8px;padding:8px;min-width:200px";
        card.innerHTML = "<b></b><div class=e></div><canvas width=240 height=48></canvas>";
        box.appendChild(card);
      }
      card.querySelector("b").textContent = name;
      card.querySelector(".e").textContent = p.errMs == null ? "sync –" : ("sync " + (p.errMs>=0?"+":"") + p.errMs.toFixed(0) + " ms");
      paint(card.querySelector("canvas"), hist[name]);
    });
  }
  function poll() {
    Promise.all([
      fetch(proxy, { cache: "no-store" }).then(function (r) { return r.json(); }),
      hasFwd ? fetch(proxy + "&addon=1", { cache: "no-store" }).then(function (r) { return r.json(); }).catch(function () { return null; }) : Promise.resolve(null)
    ]).then(function (arr) {
      var plugin = arr[0], addon = arr[1];
      document.getElementById("psStatus").textContent = fill(plugin, "plugin (this FPP)") + (addon ? "\n" + fill(addon, "Home Assistant add-on") : (hasFwd ? "\nadd-on: not reachable yet" : ""));
      cards(addon && addon.phones && addon.phones.length ? addon : plugin);
    }).catch(function (e) {
      document.getElementById("psStatus").textContent = "plugin not reachable on port " + port + " (" + e + ")";
    });
  }
  poll(); setInterval(poll, 1000);
})();
</script>
</div>
