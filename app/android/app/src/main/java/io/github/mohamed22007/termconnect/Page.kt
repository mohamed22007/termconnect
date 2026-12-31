package io.github.mohamed22007.termconnect

import android.content.Context
import android.text.InputType
import android.util.AttributeSet
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import com.getcapacitor.CapacitorWebView

/** La page de l'app. Dans le terminal, seul champ de plusieurs lignes, le clavier envoie chaque lettre tout de suite, sans corriger les mots. */
class Page(contexte: Context, attributs: AttributeSet?) : CapacitorWebView(contexte, attributs) {
    override fun onCreateInputConnection(info: EditorInfo): InputConnection? {
        val lien = super.onCreateInputConnection(info)
        if (info.inputType and InputType.TYPE_TEXT_FLAG_MULTI_LINE != 0) {
            info.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
        }
        return lien
    }
}
