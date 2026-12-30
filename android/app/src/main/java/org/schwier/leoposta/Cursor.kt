package org.schwier.leoposta

object Cursor {
    init { System.loadLibrary("leoposta_core") }
    external fun advance(previous: Long, validity: Long, oldValidity: Long, latest: Long): Long
}
