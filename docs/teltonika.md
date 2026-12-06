# Teltonika setup: heat pump (Modbus RTU) → server

```
heat pump ──RS485 (Modbus RTU)──> Teltonika router ──HTTPS POST every 60 s──> /api/ingest ──> SQLite ──> dashboard
           Modbus Serial Client                    Data to Server (HTTP)
```

**Why HTTPS POST** (and not MQTT): Data to Server can send straight to an HTTPS URL, the server
already terminates HTTPS in Caddy, and nothing else (broker, extra port) has to run on the 1 GB VPS.
The router polls and queues; the server only stores what arrives.

Menu names below are from the RUTOS 7.x wiki (RUT956). Other models with RS485 (TRB245, RUT955,
TRB145…) use the same pages. Items marked **check** are things the wiki does not document; the
`/raw` page on the server shows exactly what arrives, so they are quick to settle on the device.

## 1. Wiring

RS485 on the heat pump (often labelled A/B, D+/D−, or 485+/485−) to the router's RS485 terminals:
A↔D+/A, B↔D−/B, and GND if both sides have one. If nothing answers, swap A and B first: the naming
is not consistent between manufacturers.

**Bench test without the heat pump**: wire the router's RS485 to a USB-RS485 dongle and run
[`scripts/modbus_slave.py`](../scripts/modbus_slave.py) (needs `pip install pyserial`). It answers
as slave 1, registers 1–20, function 3 and 4, with values matching the example map, and prints every
request the router sends:

```sh
ls /dev/tty.usb*                                   # find the dongle
python3 scripts/modbus_slave.py /dev/tty.usbserial-XXXX --id 1 --baud 9600 --parity N
```

Set the router's serial settings to match (9600 8N1, Server ID 1). Then the **Test** button in step 2
should return the values the script prints. A read past register 20 gets exception 02, as on a real
device. (The script serves the old example registers 1–20, not the Haier's 40101+ map: it tests the
wiring and serial settings only.)

## 2. Read the heat pump: Services → Modbus → Modbus Serial Client

Heat pump: **Haier R290 Super Aqua** (Hydro Split / All in One), Modbus port **CN2** on the indoor
unit. Settings from the service manual (chapter 8, p. 88–93), checked on the device on 2026-12-04:

1. **Serial device**: Device `RS485`, **9600** baud, **8** data bits, parity **None**, **1** stop
   bit, flow control None, full duplex off.
2. **Modbus device**: Server ID **1**, Period `60` (seconds), Timeout `1`.
3. **Requests**: three, one per block of [`src/lib/points.ts`](../src/lib/points.ts). The router
   does **not** need to know what the registers mean: it reads raw blocks and the server decodes
   them, so changing the map never touches the router. All with Data type
   `16bit UINT, high byte first` and Function `Read holding registers (3)` (the Haier ignores
   function 4), enabled:

   | Name | First Register | Register Count | Manual registers | What's in it |
   | --- | --- | --- | --- | --- |
   | `hp1` | `40102` | `50` | 40101–40150 | on/off, mode, setpoints, pumps, outdoor + DHW tank temperature |
   | `hp2` | `40152` | `50` | 40151–40200 | water in/out, operating mode, pressures, compressor, flow, power |
   | `hp3` | `40202` | `5` | 40201–40205 | fault code and subcode |

   - **First Register = manual number + 1.** The Haier's manual numbers are the Modbus addresses
     themselves, and the serial client counts from 1. Checked with the Test button: First Register
     `40108` returns `90` (DHW setpoint 45.0 °C).
   - **At most 50 registers per request** (manual p. 89): that is why there are three requests.
   - **Test** on `hp1` should start with `1, 8, 57` (on, heating + DHW, zone 1 setpoint 28.5 °C).
   - Only one master on the bus: don't poll from a laptop on the same A/B wires while the router
     runs.

   To map more registers, open `/raw` on the server: it lists the latest value of every register in
   each block next to the point it is mapped to. Compare with the heat pump's own display. From a
   laptop on the bus, `pnpm modbus -- watch` shows the same decoded values live.

## 3. Send it: Services → Data to Server

The *Modbus* data input needs the **Advanced Data to Server Modules** package (System → Package
Manager) on some firmwares.

1. **Data input**: Type `Modbus`, Format type `Json`. Values: tick at least
   `Date (Linux timestamp)`, `Request name` and `Register data (JSON object)` (or `Raw data`).
   Data filtering: `All`.
2. **Collection**: Timer `Period`, Period `60`, Retry on (so readings are re-sent after a mobile
   outage).
3. **Server**: Type `HTTP`,
   - Server address: `https://monitoring.julian-fickers.be/api/ingest`
   - HTTP headers: `Authorization: Bearer <INGEST_TOKEN>`
     (**check**: if the header field does not work on your firmware, put the token in the URL
     instead: `https://monitoring.julian-fickers.be/api/ingest?token=<INGEST_TOKEN>`)
   - Compression: None or Gzip (both accepted).
   - HTTPS: try with *Enable secure connection* off first (the `https://` URL alone). If the router
     reports a TLS/certificate error, enable it and upload the CA that signs the site's certificate
     (Let's Encrypt *ISRG Root X1*, or Cloudflare's if the DNS record is proxied).

## 4. Check

- On the server, `https://monitoring.julian-fickers.be/raw` shows the latest registers of each
  block, and the last bodies received with what was stored from each. Expect three blocks
  (`hp1`, `hp2`, `hp3`) a minute. If a payload shows "Nothing recognised", the format differs from what
  [`parse.ts`](../src/lib/server/parse.ts) expects: adjust the parser using that body (add it as a
  test case).
- Every raw block is stored for good. After fixing a register, type or scale in `points.ts` and
  deploying, the server re-decodes all history at startup (it logs `register map changed`).
- Router side: Data to Server and Modbus pages have status/log views; **System → Logs** shows HTTP
  errors (401 = wrong token).

Manual test from any machine:

```sh
curl -X POST https://monitoring.julian-fickers.be/api/ingest \
  -H "Authorization: Bearer $INGEST_TOKEN" \
  -d '[{"TS":"'$(date +%s)'","Name":"hp3","Data":"[0, 0, 0, 0, 0]"}]'
```

If the record is proxied by Cloudflare and the router gets a 403 HTML page, Cloudflare's bot
protection is challenging it: add a WAF skip rule for `/api/ingest`, or set that record to DNS only.

## 5. Optional: Wi-Fi as uplink, with the router's own access point

If the site has Wi-Fi, the router can use it as its internet link instead of (or before) the SIM,
and still broadcast its own SSID for a laptop on site. Example: RUT206, which has a single
2.4 GHz radio (802.11 b/g/n). RutOS runs a client (station) and an access point on that radio at
the same time.

1. **Network → Wireless**: click **Scan** on the radio, pick the site's network, enter its
   password, save. This adds a client interface and a WAN interface (usually `wwan`).
2. Keep or edit the router's own AP on the same page (SSID, WPA2 password). Use a LAN subnet that
   differs from the site's network (e.g. keep `192.168.1.0/24` only if the site isn't using it).
   Devices on the router's SSID get DHCP from the router and are NAT'ed out through the site's Wi-Fi.
   On the AP's *General Setup*, *Network* stays `lan`: that field only picks the interface, it holds
   no IP. The address is set on the `lan` interface itself: **Network → LAN** (or **Network →
   Interfaces**, `lan` → Edit) → IPv4 address / netmask, then Save & Apply. The DHCP range follows
   the new subnet. The web UI moves to the new address: reconnect and browse to it.
   To check that the uplink works: **Status → Network** (or **Network → WAN**) should show `wwan`
   with an IP from the site's network. Don't expect the router to show up in a ping/port scan of
   the site's network: `wwan` is in the WAN firewall zone, which drops incoming ping and web UI
   traffic by default. That's fine, since the router only sends outgoing POSTs. If you want to
   reach the web UI from the site's network, enable remote HTTP/HTTPS under **System →
   Administration → Access Control** (strong password first).
3. **Network → Failover**: put `wwan` first and `mob1s1a1` (mobile) second, so readings keep flowing
   when the site's Wi-Fi drops. Data to Server's *Retry* re-sends whatever queued during the gap.

Limits of a single radio:

- The router's AP follows the channel of the site's network. You can't pick the AP channel.
- Throughput roughly halves (the radio receives and retransmits). Irrelevant for one POST a minute.
- 2.4 GHz only: the router can't join a 5 GHz-only network.
- When the site's Wi-Fi disappears, the radio rescans and the router's own AP may drop until the
  site's network returns. Use Ethernet on the LAN port for on-site access if that matters.
- Captive portals (guest Wi-Fi with a login page) don't work unattended.
- **check**: menu names shift slightly between RutOS releases; see the RUT206 wiki for your firmware.
