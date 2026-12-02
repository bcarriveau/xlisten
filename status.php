<?php
$pluginName = "fpp-phone-sync";
$cfg = @parse_ini_file($settings['mediaDirectory'] . "/config/plugin." . $pluginName);
$port = isset($cfg['Port']) && $cfg['Port'] != "" ? intval($cfg['Port']) : 8099;

// FPP's Content-Security-Policy connect-src is 'self' plus a few public hosts, so the
// browser cannot fetch http://<pi>:8099/status.json from a page on port 80.  Proxy it
// through this same page instead (found during the FPP 9.5 Docker demo).
if (isset($_GET['json'])) {
    header("Content-Type: application/json");
    header("Cache-Control: no-store");
    $url = "http://127.0.0.1:" . $port . "/status.json";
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
    if ($body === false || $body === "") {
        http_response_code(502);
        echo "{\"error\":\"plugin not reachable on 127.0.0.1:" . $port . "\"}";
    } else {
        echo $body;
    }
    exit;
}
?>
<div>
<h2>Phone Sync</h2>
<p>Visitor link: <a id="psLink" target="_blank"></a> &nbsp; <a id="psQr" target="_blank">Printable QR sign</a></p>
<pre id="psStatus">loading...</pre>
<script>
(function () {
  var port = <?php echo $port; ?>;
  var base = location.protocol + "//" + location.hostname + ":" + port + "/";
  var a = document.getElementById("psLink"); a.href = base; a.textContent = base;
  document.getElementById("psQr").href = base + "qr.html";
  // Same-origin proxy (plugin.php?…&json=1).  Do not fetch :8099 from this page: FPP's CSP blocks it.
  var proxy = "plugin.php?plugin=fpp-phone-sync&page=status.php&nopage=1&json=1";
  function poll() {
    fetch(proxy, { cache: "no-store" }).then(r => r.json()).then(j => {
      if (j.error) { document.getElementById("psStatus").textContent = j.error; return; }
      var m = j.cbStats ? j.cbStats.media : null, q = j.cbStats ? j.cbStats.seq : null;
      function rate(c) { return c && c.count > 1 && c.meanGapMs > 0 ? (1000 / c.meanGapMs).toFixed(1) + "/s (gaps > 100 ms: " + c.gapsOver100ms + ")" : "none yet"; }
      var st = j.state;
      document.getElementById("psStatus").textContent =
        "phones connected : " + j.clients +
        "\nMultiSync sending: " + (j.multiSyncSending ? "ON" : "OFF  <-- enable 'Send MultiSync' in Settings > MultiSync") +
        "\nnow playing      : " + (st.playing ? st.file + " @ " + st.pos.toFixed(1) + " s  (source: " + st.src + ")" : "idle") +
        "\nmedia sync rate  : " + rate(m) +
        "\nsequence sync    : " + rate(q) +
        "\ncallbacks total  : " + j.callbacks + "\nplugin version   : " + j.version;
    }).catch(e => { document.getElementById("psStatus").textContent = "plugin not reachable on port " + port + " (" + e + ")"; });
  }
  poll(); setInterval(poll, 2000);
})();
</script>
</div>
