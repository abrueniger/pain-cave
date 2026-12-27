import Foundation
import SQLite3

/// The system SQLite behind the shared store (src/core/db.ts); see src/ios/sqlite.ts for the other side.
final class Database {
    private var db: OpaquePointer?

    struct Failure: Error { let message: String }

    init(path: String) throws {
        guard sqlite3_open(path, &db) == SQLITE_OK else { throw Failure(message: message) }
    }

    deinit { sqlite3_close(db) }

    private var message: String { String(cString: sqlite3_errmsg(db)) }

    /// Runs one or more statements. `params` (JSON array) go to the first. Returns JSON { rows, rowid } or { error }.
    func run(_ sql: String, params: String) -> String {
        do {
            let values = try JSONSerialization.jsonObject(with: Data(params.utf8)) as? [Any] ?? []
            let result: [String: Any] = ["rows": try rows(sql, values), "rowid": sqlite3_last_insert_rowid(db)]
            return json(result)
        } catch let failure as Failure {
            return json(["error": failure.message])
        } catch {
            return json(["error": error.localizedDescription])
        }
    }

    private func json(_ value: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value) else { return #"{"error":"Result is not valid JSON"}"# }
        return String(decoding: data, as: UTF8.self)
    }

    private func rows(_ sql: String, _ params: [Any]) throws -> [[String: Any]] {
        var rows: [[String: Any]] = []
        try sql.withCString { start in
            var next: UnsafePointer<CChar>? = start
            var params = params
            while let current = next, current.pointee != 0 {
                var statement: OpaquePointer?
                guard sqlite3_prepare_v2(db, current, -1, &statement, &next) == SQLITE_OK else { throw Failure(message: message) }
                guard let statement else { continue } // only whitespace or a comment left
                defer { sqlite3_finalize(statement) }
                for (i, value) in params.enumerated() { try bind(value, to: statement, at: Int32(i + 1)) }
                params = []
                var step = sqlite3_step(statement)
                while step == SQLITE_ROW {
                    rows.append(row(statement))
                    step = sqlite3_step(statement)
                }
                guard step == SQLITE_DONE else { throw Failure(message: message) }
            }
        }
        return rows
    }

    private func bind(_ value: Any, to statement: OpaquePointer, at index: Int32) throws {
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        let result = switch value {
        case let text as String: sqlite3_bind_text(statement, index, text, -1, transient)
        case let number as NSNumber where CFNumberIsFloatType(number): sqlite3_bind_double(statement, index, number.doubleValue)
        case let number as NSNumber: sqlite3_bind_int64(statement, index, number.int64Value)
        default: sqlite3_bind_null(statement, index)
        }
        guard result == SQLITE_OK else { throw Failure(message: message) }
    }

    private func row(_ statement: OpaquePointer) -> [String: Any] {
        var row: [String: Any] = [:]
        for i in 0..<sqlite3_column_count(statement) {
            row[String(cString: sqlite3_column_name(statement, i))] = switch sqlite3_column_type(statement, i) {
            case SQLITE_INTEGER: sqlite3_column_int64(statement, i)
            case SQLITE_FLOAT: sqlite3_column_double(statement, i)
            case SQLITE_TEXT: String(cString: sqlite3_column_text(statement, i))
            default: NSNull()
            }
        }
        return row
    }
}
