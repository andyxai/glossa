package com.glossa.reader

import android.os.Bundle
import androidx.activity.enableEdgeToEdge

class ReaderActivity : TauriActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
    }
}
