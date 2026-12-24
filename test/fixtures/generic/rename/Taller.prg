*-----------------------------------------------------------------------------------------
NOTE	[Contrato] Banco de pruebas del rename. ;
		Parametros: ;
			tcEstado - Estado con el que arranca.
define class Taller as Custom

	lcEstado = ""

	procedure Revisar( tcEstado as String, tnOrden as Number ) as String
		local lcDetalle as String
		* El estado tcEstado se guarda en la propiedad.
		lcDetalle = "revision de " + tcEstado
		this.lcEstado = m.tcEstado
		if evaluate( "tcEstado" ) == tcEstado
			lcDetalle = lcDetalle + " (ok)"
		endif
		return lcDetalle + transform( tnOrden )
	endproc

	procedure Informar() as Void
		local lcDetalle as String
		private lcTemporal
		lcDetalle = "otro metodo, otra variable"
		lcTemporal = lcDetalle
		lnSinDeclarar = 1
		? lcDetalle, lcTemporal, lnSinDeclarar
	endproc

	procedure PorCampo( tcCampo as String ) as Void
		local lcValor
		lcValor = &tcCampo
		? lcValor
	endproc

enddefine
