<?php
$pluginName = "fpp-phone-sync";
$cfg = @parse_ini_file($settings['mediaDirectory'] . "/config/plugin." . $pluginName);
$port = isset($cfg['Port']) && $cfg['Port'] != "" ? intval($cfg['Port']) : 8099;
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
  function poll() {
    fetch(base + "status.json").then(r => r.json()).then(j => {
      document.getElementById("psStatus").textContent =
        "phones connected: " + j.clients + "\nMultiSync sending: " + j.multiSyncSending +
        "\nsync callbacks: " + j.callbacks + "\nnow: " + (j.state.playing ? j.state.file + " @ " + j.state.pos.toFixed(1) + " s" : "idle");
    }).catch(e => { document.getElementById("psStatus").textContent = "plugin not reachable on port " + port + " (" + e + ")"; });
  }
  poll(); setInterval(poll, 2000);
})();
</script>
</div>
