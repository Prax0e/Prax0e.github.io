---
title: "UDS cheat sheet: the services I reach for first"
date: 2026-12-08
tags: [Automotive, CAN]
excerpt: "A quick reference for ISO 14229 diagnostic services when you first get on an ECU's bus."
---

When I'm first connected to an ECU, these are the Unified Diagnostic Services (ISO 14229) I try, roughly in this order.

## Core services

| SID  | Service                      | Why it matters                                    |
|------|------------------------------|---------------------------------------------------|
| 0x10 | DiagnosticSessionControl     | Extended/programming sessions unlock more services |
| 0x11 | ECUReset                     | Reset after writes; sometimes resets the security lockout |
| 0x22 | ReadDataByIdentifier         | VIN, software versions, part numbers              |
| 0x27 | SecurityAccess               | Seed/key challenge in front of sensitive services  |
| 0x2E | WriteDataByIdentifier        | Writes configuration, usually behind 0x27          |
| 0x31 | RoutineControl               | Erase memory, run self-tests, check signatures     |
| 0x34 | RequestDownload              | Starts a firmware transfer to the ECU              |
| 0x36 | TransferData                 | Sends the firmware blocks                          |
| 0x3E | TesterPresent                | Keeps a non-default session alive                  |

## Getting into an extended session

On a functional (broadcast) address with ISO-TP single frames:

```text
# 0x02 = length, 0x10 0x03 = DiagnosticSessionControl → extendedDiagnosticSession
cansend can0 7DF#0210030000000000
candump can0,7E8:7F8
```

A positive response comes back with the SID plus 0x40, so `50 03`. A negative response starts with `7F`.

{% note "warning" %}
Only test on vehicles and ECUs you own or are authorised to assess. Writes and resets can leave a module unusable.
{% endnote %}

## Scripted with python-can + udsoncan

```python
import can, isotp
from udsoncan.connections import PythonIsoTpConnection
from udsoncan.client import Client

bus = can.Bus(interface="socketcan", channel="can0")
addr = isotp.Address(isotp.AddressingMode.Normal_11bits, txid=0x7E0, rxid=0x7E8)
stack = isotp.CanStack(bus, address=addr)

with Client(PythonIsoTpConnection(stack)) as client:
    client.change_session(3)            # extended session
    vin = client.read_data_by_identifier(0xF190)
    print(vin.service_data.values[0xF190])
```

*Sample post: replace or delete it once you've written your own.*
