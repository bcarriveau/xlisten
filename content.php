<?php
// Settings page (Content Setup -> Phone Sync). Uses FPP's plugin settings
// helpers (same signatures on FPP 9.5 and 10.x); values land in
// config/plugin.xlisten as  Key = "value".
$pluginName = "xlisten";
?>
<div class="settings">
<h2>Phone Sync settings</h2>
<p>Changes take effect after fppd restarts.</p>
<table class="table">
<tr><td>Enabled</td><td><?php PrintSettingCheckbox("Enabled", "Enabled", 2, 0, "1", "0", $pluginName, "", 1); ?></td></tr>
<tr><td>Web port for visitors</td><td><?php PrintSettingTextSaved("Port", 2, 0, 5, 6, $pluginName, "8099"); ?></td></tr>
<tr><td>FM radio frequency (MHz)</td><td><?php PrintSettingTextSaved("FmFrequency", 2, 0, 5, 6, $pluginName, ""); ?>
  <br><small>Example: 92.7. Leave empty if visitors should ask the show owner for the frequency.</small></td></tr>
<tr><td>Show-wide audio offset (ms)</td><td><?php PrintSettingTextSaved("GlobalOffsetMs", 2, 0, 6, 6, $pluginName, "0"); ?>
  <br><small>Positive = phones play earlier. Use it if every phone is late/early compared to your speakers or FM.</small></td></tr>
<tr><td>Forward timing to (Home Assistant add-on)</td><td><?php PrintSettingTextSaved("ForwardTo", 2, 0, 40, 30, $pluginName, ""); ?>
  <br><small>e.g. <code>192.168.1.20:32399</code> &ndash; the HA host's LAN IP and the add-on's relay port. Sends this player's
  ~50/s timing over UDP (a few KB/s). Leave empty if phones are served from this FPP.</small></td></tr>
<tr><td>Also serve phones from this FPP</td><td><?php PrintSettingCheckbox("ServeLocally", "ServeLocally", 2, 0, "1", "0", $pluginName, "", 1); ?>
  <br><small>Turn off when the HA add-on serves the phones: the show Pi then only sends timing (no web server, no audio uploads over its Wi-Fi).</small></td></tr>
</table>
<p>FPP must be sending MultiSync (Status/Control &rarr; MultiSync &rarr; "Send MultiSync") when this FPP is the player.
On a remote, it follows the player's MultiSync packets.</p>
</div>
