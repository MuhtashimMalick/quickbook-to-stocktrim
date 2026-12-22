# User Guide

*Screens show example data; names, codes and amounts are blurred.*

## 1. Signing in
Go to https://sa-qbxst.segwayz.app, enter your username and password, and press **Sign in**.

## 2. Overview
The status line shows how the last sync went and when the next one runs.

**Sync now:** press **Sync now**, then **Start sync**. The sync starts when QuickBooks Web Connector next connects.

**Check readiness:** press **Check readiness**, then **Run check**, to see what needs fixing. Nothing is changed.

**QuickBooks connection:** Connected (under 15 minutes ago), Waiting (15 minutes to 2 hours), Not connected (more than 2 hours, see part 7), Not set up (never).

## 3. History
Every sync and every StockTrim update, newest first. Open one to see its steps and result.

## 4. Issues
Records that weren't sent to StockTrim, and why. Filter by status, type or reason, or search by name or SKU. Select a row to see what happened and what to do. After fixing it in QuickBooks, it is sent at the next sync. **Export CSV** downloads the filtered records.

## 5. Purchase orders
Creates QuickBooks purchase orders from orders you have approved in StockTrim.

1. Approve the order in StockTrim.
2. Press **Check again**.
3. Tick the orders to send. An order marked *Needs fixing* says what to correct first.
4. Press **Send purchase orders to QuickBooks** and confirm.
5. Follow the progress column until the order shows as created in QuickBooks and marked Sent in StockTrim.

The order appears in QuickBooks as an open purchase order. Receive it there with **Receive Items**. It is not emailed or printed.

## 6. Settings
Set the automatic sync schedule (on or off, how often, time and time zone), then press **Save**. The Users list is read-only.

## 7. If QuickBooks isn't connecting
On the computer with the live company file:

1. Open QuickBooks with that file and close any message box.
2. Open QuickBooks Web Connector.
3. Tick the StockTrim sync application and **Auto-Run**.
4. Select it and press **Update Selected**.
5. If asked, re-enter the password set up with the connection file.
