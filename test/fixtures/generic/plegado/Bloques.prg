*-----------------------------------------------------------------------------------------
NOTE	[Contrato] Banco de pruebas del plegado. ;
		Tiene un bloque de cada tipo, unos dentro de otros. ;
		Parametros: ;
			tnFuerza - Fuerza de arranque. ;
		Retorna: Logical - .T. si arranco.
define class Camion as Custom

	* Comentario suelto de dos lineas
	* que se pliega como un grupo.
	nRuedas = 6

	procedure Arrancar( tnFuerza as Number ) as Logical
		local lcEstado as String
		lcEstado = "quieto"
		with this
			if tnFuerza > 0
				if .nRuedas > 4
					lcEstado = "pesado"
				endif
			else
				lcEstado = "parado"
			endif
		endwith
		do case
			case lcEstado == "pesado"
				lcEstado = "en marcha"
			case lcEstado == "parado"
				lcEstado = "frenado"
			otherwise
				lcEstado = "indefinido"
		endcase
		try
			this.Informar( lcEstado, ;
				tnFuerza )
		catch to loError
			lcEstado = "error"
		endtry
		text to lcTexto noshow
			Esto es texto y este endif no cierra nada.
			Tampoco este endwith.
		endtext
		return .t.
	endproc

	procedure Informar( tcEstado as String, tnFuerza as Number ) as Void
		local lcMensaje
		lcMensaje = "estado " + tcEstado + " endwith"
		for lnI = 1 to this.nRuedas
			lcMensaje = lcMensaje + "."
		endfor
		? lcMensaje

enddefine
