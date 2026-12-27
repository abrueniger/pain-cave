import CoreBluetooth

/// Thin CoreBluetooth layer: runs BleCommands and reports BleEvents (src/ios/native.ts). Which devices to use and
/// what to say to them is decided in the shared core.
final class Bluetooth: NSObject {
    var onEvent: ((String) -> Void)?

    private struct Command: Decodable {
        let op: String
        var id: String?
        var req: Int?
        var service: String?
        var characteristic: String?
        var hex: String?
        var response: Bool?
    }

    private var central: CBCentralManager!
    private var peripherals: [String: CBPeripheral] = [:]
    private var wanted: Set<String> = [] // connect requested and not yet connected
    private var connected: Set<String> = []
    private var pending: [String: [Int]] = [:] // "<id>/<what>/<uuid>" -> requests waiting for the delegate call
    private var scanning = false

    func start() {
        central = CBCentralManager(delegate: self, queue: .main)
    }

    func run(_ json: String) {
        guard let command = try? JSONDecoder().decode(Command.self, from: Data(json.utf8)) else { return }
        switch command.op {
        case "scan":
            scanning = true
            startScan()
        case "stopScan":
            scanning = false
            if central?.state == .poweredOn { central.stopScan() }
        case "connect":
            guard let id = command.id else { return }
            wanted.insert(id)
            connect(id)
        case "disconnect":
            guard let id = command.id else { return }
            wanted.remove(id)
            if let peripheral = peripherals[id], central?.state == .poweredOn { central.cancelPeripheralConnection(peripheral) }
            lost(id, error: nil)
        default:
            gatt(command)
        }
    }

    private func gatt(_ command: Command) {
        guard let id = command.id, let req = command.req, let serviceID = command.service else { return }
        guard connected.contains(id), let peripheral = peripherals[id] else { return done(req, error: "Not connected") }
        let service = CBUUID(string: serviceID)
        if command.op == "service" {
            wait(req, id, "service", service)
            return peripheral.discoverServices([service])
        }
        guard let characteristicID = command.characteristic,
              let found = peripheral.services?.first(where: { $0.uuid == service }) else { return done(req, error: "Service not found") }
        let uuid = CBUUID(string: characteristicID)
        if command.op == "characteristic" {
            wait(req, id, "characteristic", service)
            return peripheral.discoverCharacteristics([uuid], for: found)
        }
        guard let characteristic = found.characteristics?.first(where: { $0.uuid == uuid }) else {
            return done(req, error: "Characteristic \(characteristicID) not found")
        }
        if command.op == "subscribe" {
            wait(req, id, "subscribe", uuid)
            peripheral.setNotifyValue(true, for: characteristic)
        } else if command.op == "write" {
            let data = Data(hex: command.hex ?? "")
            if command.response == true {
                wait(req, id, "write", uuid)
                peripheral.writeValue(data, for: characteristic, type: .withResponse)
            } else {
                peripheral.writeValue(data, for: characteristic, type: .withoutResponse)
                done(req, error: nil)
            }
        }
    }

    private func startScan() {
        guard scanning, central?.state == .poweredOn else { return }
        // Unfiltered: older Zwift Ride firmware is only recognizable by its manufacturer data. Pairing is a foreground job.
        central.scanForPeripherals(withServices: nil)
    }

    private func connect(_ id: String) {
        guard central?.state == .poweredOn else { return } // done once Bluetooth is on
        guard let peripheral = peripherals[id]
                ?? UUID(uuidString: id).flatMap({ central.retrievePeripherals(withIdentifiers: [$0]).first }) else {
            wanted.remove(id)
            return emit(["type": "disconnected", "id": id, "error": "Unknown device"])
        }
        peripherals[id] = peripheral
        peripheral.delegate = self
        central.connect(peripheral)
    }

    private func lost(_ id: String, error: Error?) {
        connected.remove(id)
        pending = pending.filter { !$0.key.hasPrefix("\(id)/") } // the core rejects them on 'disconnected'
        emit(["type": "disconnected", "id": id, "error": error?.localizedDescription ?? ""])
    }

    private func wait(_ req: Int, _ id: String, _ what: String, _ uuid: CBUUID) {
        pending["\(id)/\(what)/\(uuid.uuidString)", default: []].append(req)
    }

    private func finish(_ peripheral: CBPeripheral, _ what: String, _ uuid: CBUUID, error: String?) {
        let key = "\(peripheral.identifier.uuidString)/\(what)/\(uuid.uuidString)"
        guard var requests = pending[key], !requests.isEmpty else { return }
        let req = requests.removeFirst()
        pending[key] = requests.isEmpty ? nil : requests
        done(req, error: error)
    }

    private func done(_ req: Int, error: String?) {
        emit(["type": "done", "req": req, "error": error ?? NSNull()])
    }

    private func emit(_ event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event) else { return }
        onEvent?(String(decoding: data, as: UTF8.self))
    }
}

extension Bluetooth: CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let state = switch central.state {
        case .poweredOn: "on"
        case .poweredOff: "off"
        case .unauthorized: "unauthorized"
        case .unsupported: "unsupported"
        default: "unknown"
        }
        emit(["type": "state", "state": state])
        if central.state == .poweredOn {
            startScan()
            wanted.forEach(connect)
        } else {
            connected.forEach { lost($0, error: nil) } // iOS doesn't report these one by one
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi: NSNumber) {
        let id = peripheral.identifier.uuidString
        peripherals[id] = peripheral
        let services = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []
        let manufacturer = advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data ?? Data()
        let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name ?? ""
        emit(["type": "found", "id": id, "name": name, "services": services.map(\.uuidString), "manufacturer": manufacturer.hex])
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        let id = peripheral.identifier.uuidString
        guard wanted.remove(id) != nil else { return central.cancelPeripheralConnection(peripheral) }
        connected.insert(id)
        emit(["type": "connected", "id": id])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        let id = peripheral.identifier.uuidString
        if wanted.remove(id) != nil { lost(id, error: error) }
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        let id = peripheral.identifier.uuidString
        if connected.contains(id) {
            lost(id, error: error)
        } else if wanted.contains(id) {
            connect(id) // the end of a connection we already gave up, with a new one requested since
        }
    }
}

extension Bluetooth: CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        let id = peripheral.identifier.uuidString
        let prefix = "\(id)/service/"
        for key in pending.keys where key.hasPrefix(prefix) {
            let uuid = CBUUID(string: String(key.dropFirst(prefix.count)))
            let found = peripheral.services?.contains { $0.uuid == uuid } ?? false
            finish(peripheral, "service", uuid, error: error?.localizedDescription ?? (found ? nil : "Service not found"))
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        finish(peripheral, "characteristic", service.uuid, error: error?.localizedDescription)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        finish(peripheral, "subscribe", characteristic.uuid, error: error?.localizedDescription)
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        finish(peripheral, "write", characteristic.uuid, error: error?.localizedDescription)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard error == nil, let value = characteristic.value else { return }
        emit(["type": "value", "id": peripheral.identifier.uuidString,
              "characteristic": characteristic.uuid.uuidString, "hex": value.hex])
    }

    func peripheral(_ peripheral: CBPeripheral, didModifyServices invalidatedServices: [CBService]) {}
}

private extension Data {
    var hex: String { map { String(format: "%02x", $0) }.joined() }

    init(hex: String) {
        self.init()
        var rest = Substring(hex)
        while rest.count >= 2 {
            append(UInt8(rest.prefix(2), radix: 16) ?? 0)
            rest = rest.dropFirst(2)
        }
    }
}
