import Darwin
import Foundation
import Security

let service = "cn.edu.bjut.network"
let account = "default"

func fail(_ message: String, _ code: Int32 = 1) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(code)
}

func baseQuery() -> [String: Any] {
    return [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: account,
    ]
}

func readInput() -> Data {
    return FileHandle.standardInput.readDataToEndOfFile()
}

func validateCredentials(_ data: Data) {
    guard
        let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let username = object["username"] as? String,
        let password = object["password"] as? String,
        !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        !password.isEmpty
    else {
        fail("invalid credential JSON")
    }
}

guard CommandLine.arguments.count == 2 else {
    fail("usage: keychain-helper get|set|delete|validate")
}

switch CommandLine.arguments[1] {
case "get":
    var query = baseQuery()
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecItemNotFound { exit(2) }
    guard status == errSecSuccess, let data = item as? Data else {
        fail("keychain read failed: \(status)")
    }
    FileHandle.standardOutput.write(data)

case "set":
    let data = readInput()
    validateCredentials(data)
    let query = baseQuery()
    let attributes: [String: Any] = [
        kSecValueData as String: data,
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
    ]
    let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if updateStatus == errSecItemNotFound {
        var item = query
        for (key, value) in attributes { item[key] = value }
        let addStatus = SecItemAdd(item as CFDictionary, nil)
        guard addStatus == errSecSuccess else { fail("keychain add failed: \(addStatus)") }
    } else if updateStatus != errSecSuccess {
        fail("keychain update failed: \(updateStatus)")
    }

case "delete":
    let status = SecItemDelete(baseQuery() as CFDictionary)
    if status == errSecItemNotFound { exit(2) }
    guard status == errSecSuccess else { fail("keychain delete failed: \(status)") }

case "validate":
    validateCredentials(readInput())
    FileHandle.standardOutput.write(Data("ok\n".utf8))

default:
    fail("unknown command")
}
