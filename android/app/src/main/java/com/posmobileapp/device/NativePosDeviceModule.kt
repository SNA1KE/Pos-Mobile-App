package com.posmobileapp.device

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableArray
import java.net.InetSocketAddress
import java.net.Socket
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import kotlin.concurrent.thread

class NativePosDeviceModule(context: ReactApplicationContext) : NativePosDeviceSpec(context) {
  override fun getName() = NAME

  override fun sendToPrinter(host: String, port: Double, bytes: ReadableArray, promise: Promise) {
    val data = ByteArray(bytes.size()) { bytes.getInt(it).toByte() }
    thread {
      try {
        Socket().use { socket ->
          socket.connect(InetSocketAddress(host, port.toInt()), 5000)
          socket.soTimeout = 5000
          socket.getOutputStream().apply { write(data); flush() }
        }
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("PRINTER_UNREACHABLE", "The printer at $host could not be reached.", e)
      }
    }
  }

  override fun pbkdf2Sha256(secret: String, saltHex: String, iterations: Double, keyBytes: Double, promise: Promise) {
    thread {
      try {
        val salt = ByteArray(saltHex.length / 2) { saltHex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        val spec = PBEKeySpec(secret.toCharArray(), salt, iterations.toInt(), keyBytes.toInt() * 8)
        val key = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
        spec.clearPassword()
        promise.resolve(key.joinToString("") { "%02x".format(it) })
      } catch (e: Exception) {
        promise.reject("HASH_FAILED", e.message, e)
      }
    }
  }

  companion object {
    const val NAME = "NativePosDevice"
  }
}
